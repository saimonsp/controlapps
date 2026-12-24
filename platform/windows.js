'use strict';

// Adapter Windows: mesmas assinaturas do linux.js, usando só ferramentas
// nativas (os/fs do Node + netstat/tasklist/sc.exe + PowerShell/CIM sob
// demanda, com cache). Sem dependência nova e sem exigir administrador:
// o que não dá para obter sem ele volta vazio/null (nunca dado fingido).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const {
    execP, fmtSize, fmtNetSpeed, parsePsDate, cpuUsageFromTimes, parseNetstatAno,
    parseTasklistCsv, parsePsJson, isDir, PORT_SIGNATURES,
} = require('./common');

const HOME = os.homedir();
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const TEMP = process.env.TEMP || os.tmpdir();
const SELF_PID = process.pid;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- PowerShell

// Força saída UTF-8 para preservar acentos em Windows PT-BR (DisplayName, hardware, etc.).
const PS_UTF8_PREFIX = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;\n';

function psJson(script, timeoutMs) {
    return execP('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_UTF8_PREFIX + script], timeoutMs || 15000)
        .then(({ stdout }) => stdout);
}

const psCache = new Map();
function cachedPs(key, ttlMs, script, timeoutMs) {
    const hit = psCache.get(key);
    if (hit && Date.now() - hit.t < ttlMs) return hit.p;
    const p = psJson(script, timeoutMs).catch(e => { psCache.delete(key); throw e; });
    psCache.set(key, { t: Date.now(), p });
    return p;
}

async function psArray(key, ttlMs, script, timeoutMs) {
    try { return parsePsJson(await cachedPs(key, ttlMs, script, timeoutMs)); }
    catch (e) { return []; }
}

// Snapshot de processos (um PowerShell para CPU/memória/topos, cache de 5 s).
function processSnapshot() {
    return cachedPs('procs', 5000, `
$ErrorActionPreference = 'SilentlyContinue'
$sid = (Get-Process -Id $PID).SessionId
$now = Get-Date
$rows = Get-Process | Select-Object Id, ProcessName, CPU, WorkingSet64, SessionId, @{n='StartTime';e={ try { $_.StartTime.ToString('o') } catch { $null } }}
@{ SessionId = $sid; Now = $now.ToString('o'); Processes = @($rows) } | ConvertTo-Json -Depth 3 -Compress
`, 15000).then(stdout => {
        const v = JSON.parse(String(stdout).trim() || '{}');
        return { sessionId: v.SessionId, now: v.Now ? new Date(v.Now) : new Date(), rows: Array.isArray(v.Processes) ? v.Processes : (v.Processes ? [v.Processes] : []) };
    }).catch(() => ({ sessionId: -1, now: new Date(), rows: [] }));
}

function memTotalBytes() { return os.totalmem() || 1; }

async function topMemory(limit) {
    const snap = await processSnapshot();
    const top = (snap.rows || [])
        .map(r => ({
            pid: Number(r.Id),
            name: String(r.ProcessName || r.Id),
            rss: Number(r.WorkingSet64) || 0,
            mine: Number(r.SessionId) === Number(snap.sessionId),
        }))
        .filter(r => Number.isInteger(r.pid) && r.pid > 0 && r.rss > 0)
        .sort((a, b) => b.rss - a.rss)
        .slice(0, limit || 10);
    return { top, zombies: 0 };
}

async function topCpuProcess() {
    const snap = await processSnapshot();
    const cores = (os.cpus() || []).length || 1;
    let me = '';
    try { me = os.userInfo().username; } catch (e) { me = process.env.USERNAME || ''; }
    let best = null;
    for (const r of (snap.rows || [])) {
        const pid = Number(r.Id);
        if (!Number.isInteger(pid) || pid <= 1 || pid === SELF_PID || !r.StartTime || r.CPU == null) continue;
        const elapsed = (snap.now - new Date(r.StartTime)) / 1000;
        if (!(elapsed >= 60)) continue;
        const pcpu = Math.min(cores * 100, (Number(r.CPU) / elapsed) * 100);
        const cand = {
            pid, user: me, pcpu,
            pmem: ((Number(r.WorkingSet64) || 0) / memTotalBytes()) * 100,
            name: String(r.ProcessName || pid),
            mine: Number(r.SessionId) === Number(snap.sessionId),
        };
        if (!best || cand.pcpu > best.pcpu) best = cand;
    }
    return best;
}

async function getProcessRss(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0) throw new Error('PID inválido');
    const stdout = await psJson(`$p = Get-Process -Id ${n} -ErrorAction SilentlyContinue; if ($p) { $p.WorkingSet64 }`, 10000);
    const rss = parseInt(String(stdout).trim(), 10);
    if (!Number.isFinite(rss)) throw new Error('processo ' + n + ' não encontrado');
    return rss;
}

function taskkill(pid, force) {
    const args = ['/PID', String(pid), '/T'];
    if (force) args.push('/F');
    return new Promise(resolve => {
        execFile('taskkill.exe', args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
            resolve({ ok: !err, out: String(stderr || stdout || '').trim() });
        });
    });
}

async function killProcess(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 1) throw new Error('PID inválido');
    if (n === SELF_PID) throw new Error('recusado: é o próprio ControlApps');
    const rss = await getProcessRss(n);
    const first = await taskkill(n, false);
    if (!first.ok && /access is denied|acesso negado|denied/i.test(first.out)) {
        return { freed: 0, permDenied: true, message: 'sem permissão (processo de outro usuário/sessão) — encerre pelo Gerenciador de Tarefas ou execute como administrador' };
    }
    await sleep(1500);
    let alive = true;
    try { await getProcessRss(n); } catch (e) { alive = false; }
    if (alive) await taskkill(n, true);
    return { freed: rss, message: 'processo ' + n + ' encerrado' };
}

function killPid(pid) {
    return taskkill(pid, true).then(r => r.ok
        ? { success: true, message: `Processo ${pid} finalizado` }
        : { success: false, message: 'Erro ao matar processo: ' + (r.out || 'taskkill falhou') });
}

function killTree(pids, force) {
    let ok = false;
    (pids || []).forEach(p => {
        if (!Number.isInteger(p) || p <= 1 || p === SELF_PID) return;
        ok = true;
        const args = ['/PID', String(p), '/T'];
        if (force) args.push('/F');
        execFile('taskkill.exe', args, { timeout: 15000, windowsHide: true }, () => { /* ignore */ });
    });
    return ok;
}

// ---------------------------------------------------------------- sistema

const cpuHist = [];
let lastCpuTimes = null;
let lastCpuSampleAt = 0;
let lastCpuUsage = 0;

function snapshotCpuTimes() {
    return (os.cpus() || []).map(c => ({ user: c.times.user, nice: c.times.nice, sys: c.times.sys, irq: c.times.irq, idle: c.times.idle }));
}

async function sampleCpuUsage() {
    const now = Date.now();
    if (lastCpuTimes && now - lastCpuSampleAt < 1000) return lastCpuUsage;
    const a = snapshotCpuTimes();
    await sleep(120);
    const b = snapshotCpuTimes();
    const usage = cpuUsageFromTimes(a, b);
    lastCpuTimes = b;
    lastCpuSampleAt = Date.now();
    lastCpuUsage = usage;
    cpuHist.push({ t: lastCpuSampleAt, usage });
    while (cpuHist.length && Date.now() - cpuHist[0].t > 15 * 60 * 1000) cpuHist.shift();
    return usage;
}

function loadFromHist(windowMs, cores, currentUsage) {
    const cutoff = Date.now() - windowMs;
    const rows = cpuHist.filter(s => s.t >= cutoff);
    const avg = rows.length ? rows.reduce((s, x) => s + x.usage, 0) / rows.length : currentUsage;
    return (avg / 100) * cores;
}

async function cpuLoad() {
    const cores = (os.cpus() || []).length || 1;
    const usage = await sampleCpuUsage();
    return {
        l1: loadFromHist(60000, cores, usage),
        l5: loadFromHist(5 * 60000, cores, usage),
        l15: loadFromHist(15 * 60000, cores, usage),
        usagePct: usage,
    };
}

function fmtUptime(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    const parts = [`up ${d}d`];
    if (h || d) parts.push(`${h}h`);
    parts.push(`${m}min`);
    return parts.join(' ');
}

function fmtDate(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function diskOf(p) {
    try {
        if (typeof fs.statfsSync !== 'function') return { total: 0, avail: 0, used: 0 };
        const s = fs.statfsSync(p);
        const total = s.bsize * s.blocks;
        const avail = s.bavail * s.bsize;
        return { total, avail, used: Math.max(0, total - avail) };
    } catch (e) { return { total: 0, avail: 0, used: 0 }; }
}

async function netEnrichment() {
    try {
        const stdout = await cachedPs('net', 4000, `
$ErrorActionPreference = 'SilentlyContinue'
$adapters = @(Get-NetAdapter | Select-Object Name, Status, Speed, LinkSpeed)
$stats = @(Get-NetAdapterStatistics | Select-Object Name, ReceivedBytes, SentBytes, ReceivedUnicastPackets, SentUnicastPackets, ReceivedDiscardedPackets, OutboundDiscardedPackets, ReceivedPacketErrors, OutboundPacketErrors)
$defRoute = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
@{ Adapters = $adapters; Stats = $stats; DefaultAlias = if ($defRoute) { $defRoute.InterfaceAlias } else { $null } } | ConvertTo-Json -Depth 3 -Compress
`, 10000);
        const v = JSON.parse(String(stdout).trim() || '{}');
        return {
            adapters: Array.isArray(v.Adapters) ? v.Adapters : (v.Adapters ? [v.Adapters] : []),
            stats: Array.isArray(v.Stats) ? v.Stats : (v.Stats ? [v.Stats] : []),
            defaultAlias: v.DefaultAlias || null,
        };
    } catch (e) { return { adapters: [], stats: [], defaultAlias: null }; }
}

async function getSystemFull() {
    const cores = (os.cpus() || []).length || 1;
    const usage = await sampleCpuUsage();
    const total = os.totalmem(), free = os.freemem();
    const disk = diskOf(HOME);
    const load = await cpuLoad();
    const [net, snap, memInfo] = await Promise.all([netEnrichment(), processSnapshot(), readMemInfo()]);
    const adapterByName = new Map((net.adapters || []).map(a => [String(a.Name), a]));
    const statsByName = new Map((net.stats || []).map(s => [String(s.Name), s]));

    const network = [];
    const ifaces = os.networkInterfaces() || {};
    for (const [name, addrs] of Object.entries(ifaces)) {
        if (/loopback/i.test(name)) continue;
        const list = addrs || [];
        const ip4 = list.find(a => a.family === 'IPv4' && !a.internal) || list.find(a => a.family === 'IPv4');
        if (!ip4 || ip4.internal) continue;
        const ad = adapterByName.get(name);
        const st = statsByName.get(name) || {};
        network.push({
            name,
            ip: ip4.address,
            mac: ip4.mac || 'N/A',
            state: ad ? (String(ad.Status).toLowerCase() === 'up' ? 'up' : 'down') : 'up',
            speed: ad ? fmtNetSpeed(ad.Speed || ad.LinkSpeed) : 'N/A',
            default: !!net.defaultAlias && name === net.defaultAlias,
            rx_bytes: Number(st.ReceivedBytes) || 0,
            rx_packets: Number(st.ReceivedUnicastPackets) || 0,
            rx_errors: Number(st.ReceivedPacketErrors) || 0,
            rx_drop: Number(st.ReceivedDiscardedPackets) || 0,
            tx_bytes: Number(st.SentBytes) || 0,
            tx_packets: Number(st.SentUnicastPackets) || 0,
            tx_errors: Number(st.OutboundPacketErrors) || 0,
            tx_drop: Number(st.OutboundDiscardedPackets) || 0,
        });
    }

    const procRows = (snap.rows || []).filter(r => Number.isInteger(Number(r.Id)));
    const memPctOf = r => Number((((Number(r.WorkingSet64) || 0) / memTotalBytes()) * 100).toFixed(1));
    const cpuOf = r => {
        if (!r.StartTime || r.CPU == null) return 0;
        const elapsed = Math.max(1, (snap.now - new Date(r.StartTime)) / 1000);
        return Number(Math.min(cores * 100, (Number(r.CPU) / elapsed) * 100).toFixed(1));
    };
    const topMem = [...procRows].sort((a, b) => (Number(b.WorkingSet64) || 0) - (Number(a.WorkingSet64) || 0)).slice(0, 5)
        .map(r => ({ pid: Number(r.Id), cpu: cpuOf(r), mem: memPctOf(r), name: String(r.ProcessName || r.Id) }));
    const topCpu = procRows
        .filter(r => r.StartTime && r.CPU != null)
        .map(r => ({ pid: Number(r.Id), cpu: cpuOf(r), mem: memPctOf(r), name: String(r.ProcessName || r.Id) }))
        .sort((a, b) => b.cpu - a.cpu)
        .slice(0, 5);

    const swapTotalMb = Math.round(((memInfo && memInfo.swapTotal) || 0) / 1048576);
    const swapUsedMb = Math.round(Math.max(0, ((memInfo && memInfo.swapTotal) || 0) - ((memInfo && memInfo.swapFree) || 0)) / 1048576);

    return {
        hostname: os.hostname(),
        kernel: os.release(),
        uptime: fmtUptime(os.uptime()),
        os: os.version() || 'Windows',
        date: fmtDate(new Date()),
        cpu: {
            model: (os.cpus()[0] && os.cpus()[0].model) || 'N/A',
            cores,
            usage: Number(usage.toFixed(1)),
            load1: Number(load.l1.toFixed(2)),
            load5: Number(load.l5.toFixed(2)),
            load15: Number(load.l15.toFixed(2)),
        },
        memory: {
            total: Math.round(total / 1048576),
            used: Math.round((total - free) / 1048576),
            free: Math.round(free / 1048576),
            percent: total ? Number((((total - free) / total) * 100).toFixed(1)) : 0,
            swap_total: swapTotalMb,
            swap_used: swapUsedMb,
        },
        disk: {
            total: fmtSize(disk.total),
            used: fmtSize(disk.used),
            available: fmtSize(disk.avail),
            percent: disk.total ? Math.round((disk.used / disk.total) * 100) : 0,
            inode_total: '0',
            inode_used: '0',
            inode_percent: 0,
        },
        network,
        top_cpu: topCpu,
        top_mem: topMem,
    };
}

// Nunca derruba o Dashboard: se qualquer enriquecimento (PowerShell/CIM) falhar,
// devolve o básico de os.* em vez de HTTP 500.
async function getSystem() {
    try {
        return await getSystemFull();
    } catch (e) {
        try { console.error('[controlapps] enriquecimento do Windows falhou, usando dados básicos:', e && e.message); } catch (_) { /* ignore */ }
        let usage = 0;
        try { usage = await sampleCpuUsage(); } catch (_) { /* ignore */ }
        const cores = (os.cpus() || []).length || 1;
        const total = os.totalmem(), free = os.freemem();
        const disk = diskOf(HOME);
        return {
            hostname: os.hostname(),
            kernel: os.release(),
            uptime: fmtUptime(os.uptime()),
            os: os.version() || 'Windows',
            date: fmtDate(new Date()),
            cpu: { model: (os.cpus()[0] && os.cpus()[0].model) || 'N/A', cores, usage: Number(usage.toFixed(1)), load1: 0, load5: 0, load15: 0 },
            memory: { total: Math.round(total / 1048576), used: Math.round((total - free) / 1048576), free: Math.round(free / 1048576), percent: total ? Number((((total - free) / total) * 100).toFixed(1)) : 0, swap_total: 0, swap_used: 0 },
            disk: { total: fmtSize(disk.total), used: fmtSize(disk.used), available: fmtSize(disk.avail), percent: disk.total ? Math.round((disk.used / disk.total) * 100) : 0, inode_total: '0', inode_used: '0', inode_percent: 0 },
            network: [], top_cpu: [], top_mem: [],
        };
    }
}

function getOsName() { return os.version() || ('Windows ' + os.release()); }

// ---------------------------------------------------------------- hardware

const SMBIOS_TYPE = { 20: 'DDR', 21: 'DDR2', 24: 'DDR3', 26: 'DDR4', 34: 'DDR5' };
const CPU_ARCH = { 0: 'x86', 5: 'ARM', 9: 'x64', 12: 'ARM64' };
const BAT_STATUS = { 1: 'Descarregando', 2: 'Em uso (AC)', 3: 'Carregando (AC)', 4: 'Carregando (AC)', 5: 'Carregando (AC)', 6: 'Carregando (AC)', 7: 'Carregando (AC)', 8: 'Carregando (AC)', 9: 'Carregando (AC)', 10: 'Carregando (AC)', 11: 'Carregando (AC)' };

async function getHardware() {
    const stdout = await cachedPs('hw', 25000, `
$ErrorActionPreference = 'SilentlyContinue'
$cs = Get-CimInstance Win32_ComputerSystem
$bb = Get-CimInstance Win32_BaseBoard
$bios = Get-CimInstance Win32_BIOS | Select-Object Manufacturer, SMBIOSBIOSVersion, Version, @{n='ReleaseDate';e={ if ($_.ReleaseDate) { $_.ReleaseDate.ToString('yyyy-MM-dd') } else { $null } }}
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$enc = Get-CimInstance Win32_SystemEnclosure | Select-Object -First 1
$gpus = @(Get-CimInstance Win32_VideoController | Select-Object Name)
$audios = @(Get-CimInstance Win32_SoundDevice | Select-Object Name)
$nets = @(Get-CimInstance Win32_NetworkAdapter -Filter 'PhysicalAdapter=True' | Select-Object Name)
$usb = @(Get-CimInstance Win32_USBController)
$disks = @(Get-CimInstance Win32_DiskDrive | Select-Object Model, Size)
$rams = @(Get-CimInstance Win32_PhysicalMemory | Select-Object Capacity, Speed, SMBIOSMemoryType)
$bat = Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargePercent, BatteryStatus
@{ CS = $cs; BB = $bb; BIOS = $bios; CPU = $cpu; ENC = $enc; GPUs = $gpus; Audios = $audios; Nets = $nets; UsbCount = $usb.Count; Disks = $disks; RAMs = $rams; BAT = $bat } | ConvertTo-Json -Depth 4 -Compress
`, 20000);
    const v = JSON.parse(String(stdout).trim() || '{}');
    const arr = x => Array.isArray(x) ? x : (x ? [x] : []);
    const cs = v.CS || {}, bb = v.BB || {}, bios = v.BIOS || {}, cpu = v.CPU || {}, enc = v.ENC || {};
    const chassis = Array.isArray(enc.ChassisTypes) ? enc.ChassisTypes[0] : enc.ChassisTypes;
    const rams = arr(v.RAMs);
    const totalMb = Math.round(rams.reduce((s, r) => s + (Number(r.Capacity) || 0), 0) / 1048576);
    const bat = v.BAT || null;
    const relDate = parsePsDate(bios.ReleaseDate);
    return {
        system: {
            vendor: cs.Manufacturer || 'N/A',
            product: cs.Model || 'N/A',
            family: cs.SystemFamily || 'N/A',
            serial: cs.SerialNumber || 'N/A',
            chassis: chassis != null ? String(chassis) : 'N/A',
        },
        bios: {
            vendor: bios.Manufacturer || 'N/A',
            version: bios.SMBIOSBIOSVersion || bios.Version || 'N/A',
            date: relDate,
        },
        board: {
            vendor: bb.Manufacturer || 'N/A',
            name: bb.Product || 'N/A',
            version: bb.Version || 'N/A',
            serial: bb.SerialNumber || 'N/A',
        },
        cpu: {
            vendor: cpu.Manufacturer || 'N/A',
            model: String(cpu.Name || 'N/A').trim(),
            arch: CPU_ARCH[cpu.Architecture] || String(cpu.Architecture ?? 'N/A'),
            mhz: cpu.MaxClockSpeed || 'N/A',
            cache: cpu.L3CacheSize ? (cpu.L3CacheSize + ' KB') : (cpu.L2CacheSize ? (cpu.L2CacheSize + ' KB') : 'N/A'),
            cores: cpu.NumberOfCores || 'N/A',
            threads: cpu.NumberOfLogicalProcessors || 'N/A',
            flags: '',
        },
        chipset: 'N/A',
        gpu: arr(v.GPUs)[0] ? (arr(v.GPUs)[0].Name || 'N/A') : 'N/A',
        gpu2: arr(v.GPUs)[1] ? (arr(v.GPUs)[1].Name || '') : '',
        audio: arr(v.Audios)[0] ? (arr(v.Audios)[0].Name || 'N/A') : 'N/A',
        net_pci: arr(v.Nets).map(n => n.Name).filter(Boolean),
        usb_controllers: Number(v.UsbCount) || 0,
        storage: arr(v.Disks).map((d, i) => ({ name: 'Disco ' + (i + 1), size: fmtSize(d.Size), model: d.Model || 'N/A' })),
        memory: {
            total_mb: totalMb,
            dimms: rams.length,
            speed: rams[0] && rams[0].Speed ? (rams[0].Speed + ' MT/s') : 'N/A',
            type: rams[0] ? (SMBIOS_TYPE[rams[0].SMBIOSMemoryType] || 'N/A') : 'N/A',
        },
        battery: {
            status: bat ? (BAT_STATUS[bat.BatteryStatus] || 'N/A') : 'N/A',
            percent: bat && bat.EstimatedChargePercent != null ? bat.EstimatedChargePercent : 'N/A',
        },
        thermal: { core: 'N/A', cpu: 'N/A', fans: 0 },
    };
}

// ---------------------------------------------------------------- serviços/portas

async function listListeningPorts() {
    try {
        const { stdout } = await execP('netstat.exe', ['-ano'], 10000);
        return parseNetstatAno(stdout).map(p => {
            const i = p.addr.lastIndexOf(':');
            return { port: Number(p.port), host: p.addr.slice(0, i), pid: Number(p.pid), inode: '' };
        });
    } catch (e) { return []; }
}

async function listServices() {
    const [portsRaw, services] = await Promise.all([
        execP('netstat.exe', ['-ano'], 10000).then(({ stdout }) => parseNetstatAno(stdout)).catch(() => []),
        psArray('svcs', 8000, `Get-Service | Where-Object { $_.Status -eq 'Running' -or $_.StartType -eq 'Automatic' } | Select-Object Name, Status, DisplayName | ConvertTo-Json -Depth 2 -Compress`, 15000),
    ]);
    let names = new Map();
    try {
        const { stdout } = await execP('tasklist.exe', ['/FO', 'CSV'], 10000);
        names = parseTasklistCsv(stdout);
    } catch (e) { /* nomes ficam unknown */ }
    // Escopo pela sessão: processos da nossa sessão = usuário; demais (serviços) = sistema.
    // Nome: tasklist -> snapshot de processos -> assinatura da porta (netstat já dá o PID).
    const snap = await processSnapshot();
    const sessionByPid = new Map((snap.rows || []).map(r => [Number(r.Id), Number(r.SessionId)]));
    const procNameByPid = new Map((snap.rows || []).map(r => [Number(r.Id), String(r.ProcessName || '')]));
    let me = '';
    try { me = os.userInfo().username; } catch (e) { me = process.env.USERNAME || ''; }
    const listening = portsRaw.map(p => {
        const sess = sessionByPid.get(Number(p.pid));
        const isUser = sess !== undefined && sess === Number(snap.sessionId);
        let name = names.get(p.pid) || procNameByPid.get(Number(p.pid)) || '';
        let identifiedBy = 'process';
        if (!name) {
            const sig = PORT_SIGNATURES[String(p.port)];
            if (sig) { name = sig; identifiedBy = 'port'; } else { name = 'unknown'; identifiedBy = 'unknown'; }
        }
        return { ...p, name, scope: isUser ? 'user' : 'system', owner: isUser ? (me || 'usuário') : 'SYSTEM', identifiedBy };
    });
    const systemd = services.map(s => ({
        name: String(s.Name),
        status: String(s.Status).toLowerCase() === 'running' ? 'active' : 'inactive',
        desc: String(s.DisplayName || s.Name),
        scope: 'system',
        owner: 'SYSTEM',
    })).filter(s => s.name);
    return { listening, systemd, zombies: [] };
}

function listZombies() { return []; }

// Informações para relançar um processo igual (linha de comando via CIM).
// O Windows não expõe o cwd de outro processo: usa-se o cwd do servidor.
async function getProcessLaunchInfo(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0) throw new Error('PID inválido');
    const stdout = await psJson(`Get-CimInstance Win32_Process -Filter "ProcessId = ${n}" | Select-Object CommandLine, ExecutablePath | ConvertTo-Json -Depth 2 -Compress`, 10000);
    const rows = parsePsJson(stdout);
    const r = rows[0];
    if (!r || !r.CommandLine) throw new Error('processo ' + n + ' sem CommandLine legível');
    return { commandLine: String(r.CommandLine), cwd: process.cwd(), env: {} };
}

function spawnProcess(info, logFile) {
    let fd = null;
    try { fd = fs.openSync(logFile, 'a'); } catch (e) { /* ignore */ }
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/c', info.commandLine], {
        cwd: info.cwd || process.cwd(),
        detached: true,
        windowsHide: true,
        stdio: ['ignore', fd === null ? 'ignore' : fd, fd === null ? 'ignore' : fd],
        env: { ...process.env, ...(info.env || {}) },
    });
    if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
    child.unref();
    return child;
}

function scRun(action, service) {
    return new Promise(resolve => {
        execFile('sc.exe', [action, String(service)], { timeout: 30000, windowsHide: true }, (err, stdout, stderr) => {
            resolve({ ok: !err, out: String(stderr || stdout || '').trim() });
        });
    });
}

async function controlService(action, service, scope) {
    // No Windows os serviços listados são do sistema; `scope` é aceito por
    // paridade de interface com o Linux (serviços --user) e ignorado aqui.
    void scope;
    if (!['start', 'stop', 'restart'].includes(action)) return { success: false, message: 'Ação inválida' };
    let r;
    if (action === 'start') r = await scRun('start', service);
    else if (action === 'stop') r = await scRun('stop', service);
    else {
        await scRun('stop', service);
        await sleep(600);
        r = await scRun('start', service);
    }
    if (r.ok) return { success: true, message: `Serviço ${service} ${action} com sucesso` };
    const hint = /denied|access/i.test(r.out) ? ' (iniciar/parar serviços do sistema pode exigir executar como administrador)' : '';
    return { success: false, message: (r.out || 'sc.exe falhou') + hint };
}

function buildPortOwners(ports) {
    const owners = new Map();
    (ports || []).forEach(p => {
        if (p.pid) {
            if (!owners.has(p.port)) owners.set(p.port, new Set());
            owners.get(p.port).add(p.pid);
        }
    });
    return owners;
}

async function listProcesses() {
    const rows = await psArray('cimprocs', 3000, `Get-CimInstance Win32_Process | Select-Object ProcessId, Name, ExecutablePath, CommandLine | ConvertTo-Json -Depth 2 -Compress`, 15000);
    return rows.map(r => ({
        pid: Number(r.ProcessId),
        cmd: String(r.CommandLine || r.Name || ''),
        cwd: '',
        exe: String(r.ExecutablePath || ''),
        unit: '',
    })).filter(p => Number.isInteger(p.pid) && p.pid > 0);
}

// ---------------------------------------------------------------- disco/meminfo/logs

async function readMemInfo() {
    let swapTotal = 0, swapFree = 0;
    try {
        const rows = await psArray('pagefile', 30000, `Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize, CurrentUsage | ConvertTo-Json -Depth 2 -Compress`, 10000);
        const allocMb = rows.reduce((s, r) => s + (Number(r.AllocatedBaseSize) || 0), 0);
        const usedMb = rows.reduce((s, r) => s + (Number(r.CurrentUsage) || 0), 0);
        swapTotal = allocMb * 1048576;
        swapFree = Math.max(0, (allocMb - usedMb) * 1048576);
    } catch (e) { /* swap fica 0 */ }
    return {
        total: os.totalmem() || 0,
        available: os.freemem() || 0,
        cached: 0,
        buffers: 0,
        swapTotal,
        swapFree,
    };
}

function diskUsage(p) {
    const d = diskOf(p);
    if (!d.total) return Promise.resolve(null);
    return Promise.resolve({
        size: d.total, used: d.used, avail: d.avail,
        pct: Math.round((d.used / d.total) * 100),
        mount: path.parse(p).root,
    });
}

function inodeUsage() { return Promise.resolve(null); }
function dirSizeFast(root, fallback) { return Promise.resolve((() => { try { return fallback ? fallback(root) : 0; } catch (e) { return 0; } })()); }

async function failedUnits() {
    try {
        const stdout = await cachedPs('failedsvcs', 60000, `(Get-Service | Where-Object { $_.StartType -eq 'Automatic' -and $_.Status -ne 'Running' } | Measure-Object).Count`, 15000);
        const n = parseInt(String(stdout).trim(), 10);
        return Number.isFinite(n) ? n : 0;
    } catch (e) { return 0; }
}
function failedLabel(n) { return n + ' serviço(s) automático(s) parado(s)'; }
function failedDetail() {
    return 'Serviços configurados para iniciar automaticamente estão parados — podem ter falhado ao iniciar. Veja na aba Serviços (alguns exigem administrador para iniciar).';
}

function maxTempC() { return null; }
function uptimeDays() { return (Number(os.uptime()) || 0) / 86400; }
function journalUsage() { return Promise.resolve(0); }
function vacuumJournalUser() { return Promise.reject(new Error('vacuum de journal não se aplica ao Windows')); }
function systemLogInfo() { return Promise.resolve(null); }

function freeMemCache() {
    return Promise.resolve({
        ok: false, needsSudo: false, freed: 0, command: null,
        message: 'O Windows administra a memória automaticamente — não há equivalente seguro ao drop_caches do Linux nesta interface.',
    });
}

// ---------------------------------------------------------------- caches/caminhos

function scanProfileCaches(baseDir, label) {
    const out = [];
    let subs = [];
    try { subs = fs.readdirSync(baseDir, { withFileTypes: true }).filter(e => e.isDirectory()); } catch (e) { return out; }
    for (const s of subs) {
        for (const sub of ['Cache', 'Code Cache', 'GPUCache', 'cache2', 'ShaderCache']) {
            const p = path.join(baseDir, s.name, sub);
            if (isDir(p)) out.push({ label: label + ' · ' + s.name + ' · ' + sub, path: p });
        }
    }
    return out;
}

function knownCacheDirs() {
    const dirs = [];
    const add = (label, p) => { if (p && isDir(p)) dirs.push({ label, path: p }); };
    dirs.push(...scanProfileCaches(path.join(LOCALAPPDATA, 'Google', 'Chrome', 'User Data'), 'Chrome'));
    dirs.push(...scanProfileCaches(path.join(LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'), 'Edge'));
    dirs.push(...scanProfileCaches(path.join(LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data'), 'Brave'));
    dirs.push(...scanProfileCaches(path.join(LOCALAPPDATA, 'Mozilla', 'Firefox', 'Profiles'), 'Firefox'));
    add('Discord · Cache', path.join(APPDATA, 'discord', 'Cache'));
    add('Teams · Cache', path.join(APPDATA, 'Microsoft', 'Teams', 'Cache'));
    add('Spotify · Cache', path.join(LOCALAPPDATA, 'Spotify', 'Cache'));
    add('pip cache', path.join(LOCALAPPDATA, 'pip', 'cache'));
    add('VS Code · Cache', path.join(APPDATA, 'Code', 'Cache'));
    return dirs;
}

function shellSpec() { return { file: process.env.ComSpec || 'cmd.exe', prefix: ['/c'] }; }

function tmpRoots() {
    const out = [];
    for (const r of [TEMP, path.join(LOCALAPPDATA, 'Temp'), os.tmpdir()]) {
        if (r && isDir(r) && !out.some(x => String(x).toLowerCase() === String(r).toLowerCase())) out.push(r);
    }
    return out;
}
function tmpLabel(count) { return count + ' arquivo(s) temporário(s) sem uso há mais de 7 dias nas pastas temporárias do Windows. Nada fora dessas pastas é tocado.'; }

function allowedRoots() {
    const out = [HOME];
    for (const r of [os.tmpdir(), TEMP]) {
        if (r && !out.some(x => String(x).toLowerCase() === String(r).toLowerCase())) out.push(r);
    }
    return out;
}

function userCacheRoot() { return LOCALAPPDATA; }
function userCacheDetail() {
    return 'Só caches conhecidos em %LOCALAPPDATA% (navegadores, Discord, Spotify, pip…) — eles são recriados ao abrir os apps. Seus documentos, fotos, downloads e projetos não são tocados.';
}
function npmCacheDir() { return process.env.npm_config_cache || path.join(LOCALAPPDATA, 'npm-cache'); }
function pythonCmd() { return 'python'; }
function venvPythonRel() { return path.join('venv', 'Scripts', 'python.exe'); }
function venvPipCmd() { return 'venv\\Scripts\\pip install -r requirements.txt'; }
function projectsDir() { return path.join(HOME, 'projects'); }
function stopSelfHint() { return 'Feche a janela do terminal onde o ControlApps roda (Ctrl+C).'; }
function hasJournal() { return false; }

module.exports = {
    id: 'windows', isWindows: true, cpuLoadKind: 'usage',
    getSystem, getHardware, getOsName, listServices, controlService, killPid,
    readMemInfo, topMemory, getProcessRss, killProcess, topCpuProcess, getProcessLaunchInfo, spawnProcess,
    failedUnits, failedLabel, failedDetail, maxTempC, uptimeDays, cpuLoad,
    diskUsage, inodeUsage, dirSizeFast, journalUsage, vacuumJournalUser,
    systemLogInfo, freeMemCache, killTree, listProcesses, listListeningPorts,
    buildPortOwners, listZombies, shellSpec, tmpRoots, tmpLabel, allowedRoots,
    userCacheRoot, userCacheDetail, npmCacheDir, pythonCmd, venvPythonRel,
    venvPipCmd, projectsDir, stopSelfHint, hasJournal, knownCacheDirs,
};
