'use strict';

// Adapter Linux: concentra tudo que depende de /proc, /sys, bash, systemctl,
// journalctl, ss/df/ps. Os scripts scripts/*.sh continuam existindo e são
// usados aqui (mesmas saídas de hoje); smart.js/apps.js/server.js não mudam
// de contrato — só passam a pedir os dados a este módulo.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { execP, humanToBytes, PORT_SIGNATURES, findProcessByPortToken, nameFromCmdline } = require('./common');

const ROOT = path.join(__dirname, '..');
const HOME = os.homedir();
const MY_UID = (typeof process.getuid === 'function') ? process.getuid() : -1;
const SELF_PID = process.pid;

function scriptJson(name, timeoutMs) {
    return new Promise((resolve, reject) => {
        execFile('bash', [path.join(ROOT, 'scripts', name)], { timeout: timeoutMs || 10000 }, (err, stdout) => {
            if (err) return reject(err);
            try { resolve(JSON.parse(String(stdout).trim())); }
            catch (e) { reject(e); }
        });
    });
}

// ------------------------------------------------------------- sistema/hardware

function getSystem() { return scriptJson('system_info.sh', 10000); }
function getHardware() { return scriptJson('hardware_info.sh', 15000); }

function getOsName() {
    try {
        const txt = fs.readFileSync('/etc/os-release', 'utf8');
        const m = txt.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
        return (m && m[1].trim()) || 'Linux';
    } catch (e) { return 'Linux'; }
}

// Dono de um PID pelo /proc (uid efetivo -> username via /etc/passwd).
let passwdCache = null;
function usernameForUid(uid) {
    try {
        if (!passwdCache) {
            passwdCache = new Map();
            fs.readFileSync('/etc/passwd', 'utf8').split('\n').forEach(l => {
                const f = l.split(':');
                if (f.length >= 3) passwdCache.set(Number(f[2]), f[0]);
            });
        }
        return passwdCache.get(uid) || String(uid);
    } catch (e) { return String(uid); }
}

function pidOwner(pid) {
    try {
        const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
        const m = /^Uid:\s+(\d+)/m.exec(status);
        const uid = m ? Number(m[1]) : -1;
        return { uid, owner: usernameForUid(uid), scope: uid === MY_UID ? 'user' : 'system' };
    } catch (e) { return { uid: -1, owner: 'unknown', scope: 'system' }; }
}

// Todos os processos legíveis via /proc: pid -> {comm, cmd, uid}. comm/cmdline
// são legíveis para processos de outros usuários (o fd não é) — é o que permite
// identificar portas de processos root sem sudo na maioria dos casos.
function scanProcBasic() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync('/proc'); } catch (e) { return out; }
    for (const name of names) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        let comm = '', cmd = '', uid = -1, unit = '';
        try { comm = fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim(); } catch (e) { /* ignore */ }
        try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').filter(Boolean).join(' '); } catch (e) { /* ignore */ }
        try {
            const m = /([^/\s:]+\.service)\b/.exec(fs.readFileSync('/proc/' + pid + '/cgroup', 'utf8'));
            if (m) unit = m[1];
        } catch (e) { /* ignore */ }
        try {
            const m = /^Uid:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + pid + '/status', 'utf8'));
            if (m) uid = Number(m[1]);
        } catch (e) { /* ignore */ }
        if (comm || cmd) out.push({ pid, comm, cmd, uid, unit });
    }
    return out;
}

// Mapa inode de socket -> PID apenas dos processos cujos fds conseguimos ler
// (normalmente os nossos; para root sem sudo vem vazio e seguimos p/ cmdline).
function scanFdOwners() {
    const owners = new Map();
    let names = [];
    try { names = fs.readdirSync('/proc'); } catch (e) { return owners; }
    for (const name of names) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        let fds;
        try { fds = fs.readdirSync('/proc/' + pid + '/fd'); } catch (e) { continue; }
        for (const fd of fds) {
            let link;
            try { link = fs.readlinkSync('/proc/' + pid + '/fd/' + fd); } catch (e) { continue; }
            const m = /^socket:\[(\d+)\]$/.exec(link);
            if (m && !owners.has(m[1])) owners.set(m[1], pid);
        }
    }
    return owners;
}

// Enriquece cada porta escutando: tenta PID+nome (ss -> /proc comm/cmdline ->
// inode -> porta na cmdline -> assinatura). Nada fica "unknown" sem ao menos
// tentar todas as fontes; o campo identifiedBy diz qual fonte resolveu.
function enrichListening(listening) {
    const procs = scanProcBasic();
    const byPid = new Map(procs.map(p => [p.pid, p]));
    const hasUnknown = (listening || []).some(p => !(Number(p.pid) > 0) || !p.name || p.name === 'unknown');
    let fdOwners = null;
    let inodeByPort = null;
    if (hasUnknown) {
        fdOwners = scanFdOwners();
        inodeByPort = new Map();
        for (const lp of listListeningPorts()) {
            if (!inodeByPort.has(lp.port)) inodeByPort.set(lp.port, []);
            inodeByPort.get(lp.port).push(lp.inode);
        }
    }
    return (listening || []).map(p => {
        let pid = Number(p.pid) || 0;
        let proc = pid ? byPid.get(pid) : null;
        let name = (p.name && p.name !== 'unknown') ? p.name : (proc ? (proc.comm || nameFromCmdline(proc.cmd)) : '');
        let identifiedBy = pid ? 'process' : '';
        if (!pid || !name) {
            if (fdOwners && inodeByPort) {
                for (const inode of (inodeByPort.get(Number(p.port)) || [])) {
                    const cand = fdOwners.get(String(inode));
                    if (cand) { pid = cand; proc = byPid.get(pid); name = proc ? (proc.comm || nameFromCmdline(proc.cmd) || '') : ''; identifiedBy = 'inode'; break; }
                }
            }
        }
        if ((!pid || !name) && p.unit) {
            // cgroup do systemd (via `ss -e`): casa o processo com a unidade.
            const byUnit = procs.find(pr => pr.unit && (pr.unit === p.unit || pr.unit.replace(/\.service$/, '') === p.unit.replace(/\.service$/, '')));
            if (byUnit) {
                pid = byUnit.pid; proc = byUnit;
                name = proc.comm || nameFromCmdline(proc.cmd) || p.unit.replace(/\.service$/, '');
                identifiedBy = 'unit';
            }
        }
        if (!pid || !name) {
            const cand = findProcessByPortToken(procs, Number(p.port), SELF_PID);
            if (cand) { pid = cand.pid; proc = byPid.get(pid) || cand; name = proc.comm || nameFromCmdline(proc.cmd) || p.name; identifiedBy = 'cmdline'; }
        }
        if ((!name || name === 'unknown') && !pid) {
            const sig = PORT_SIGNATURES[String(p.port)];
            if (sig) { name = sig; identifiedBy = 'port'; }
        }
        if (!name) name = 'unknown';
        if (!identifiedBy) identifiedBy = pid ? 'process' : 'unknown';
        const uid = proc && proc.uid >= 0 ? proc.uid : (pid ? pidOwner(pid).uid : -1);
        const owner = uid >= 0 ? usernameForUid(uid) : (identifiedBy === 'port' ? 'root' : 'unknown');
        const scope = pid ? (uid === MY_UID ? 'user' : 'system') : 'system';
        return { ...p, pid: String(pid), name, scope, owner, identifiedBy };
    });
}

// Processos zumbis (estado Z) com PID, nome, pai e dono — para a aba Serviços
// poder mostrar exatamente o que o insight de zumbis encontrou.
function listZombies() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync('/proc'); } catch (e) { return out; }
    for (const name of names) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        let status = '';
        try { status = fs.readFileSync('/proc/' + pid + '/status', 'utf8'); } catch (e) { continue; }
        const stateM = /^State:\s+(\w)/m.exec(status);
        if (!stateM || stateM[1] !== 'Z') continue;
        const nameM = /^Name:\s+(.+)$/m.exec(status);
        const ppidM = /^PPid:\s+(\d+)/m.exec(status);
        const uidM = /^Uid:\s+(\d+)/m.exec(status);
        const uid = uidM ? Number(uidM[1]) : -1;
        out.push({
            pid: String(pid),
            ppid: ppidM ? Number(ppidM[1]) : 0,
            name: nameM ? nameM[1].trim() : String(pid),
            scope: uid === MY_UID ? 'user' : 'system',
            owner: uid >= 0 ? usernameForUid(uid) : 'unknown',
            identifiedBy: 'process',
        });
    }
    out.sort((a, b) => Number(a.pid) - Number(b.pid));
    return out;
}

function listServices() {
    return scriptJson('list_services.sh', 10000).then(data => {
        data.zombies = listZombies();
        data.listening = enrichListening(data.listening || []);
        data.systemd = (data.systemd || []).map(s => ({ ...s, scope: s.scope === 'user' ? 'user' : 'system' }));
        return data;
    });
}

// Informações para relançar um processo igual (argv, cwd e env do /proc).
async function getProcessLaunchInfo(pid) {
    const cmdline = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').filter(Boolean);
    if (!cmdline.length) throw new Error('processo ' + pid + ' sem cmdline legível');
    let cwd = '';
    try { cwd = fs.readlinkSync('/proc/' + pid + '/cwd'); } catch (e) { /* sem permissão: usa o cwd do servidor */ }
    const env = {};
    try {
        for (const kv of fs.readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0')) {
            const i = kv.indexOf('=');
            if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
        }
    } catch (e) { /* sem permissão: herda o env do servidor */ }
    return { argv: cmdline, cwd: cwd || process.cwd(), env };
}

function spawnProcess(info, logFile) {
    let fd = null;
    try { fd = fs.openSync(logFile, 'a'); } catch (e) { /* ignore */ }
    const child = spawn(info.argv[0], info.argv.slice(1), {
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

function controlService(action, service, scope) {
    return new Promise(resolve => {
        if (!['start', 'stop', 'restart'].includes(action)) {
            return resolve({ success: false, message: 'Ação inválida' });
        }
        execFile('bash', [path.join(ROOT, 'scripts', 'control_service.sh'), action, String(service), scope === 'user' ? 'user' : 'system'], { timeout: 30000 }, (err, stdout) => {
            if (err) return resolve({ success: false, message: err.message });
            try { resolve(JSON.parse(String(stdout).trim())); }
            catch (e) {
                // O script monta o JSON na mão; mensagem com aspas/quebras (ex.: erro do sudo)
                // pode quebrar o parse. Recupera o texto da mensagem em vez de devolver o JSON cru.
                const raw = String(stdout || '').trim();
                const m = raw.match(/"message"\s*:\s*"([\s\S]*)"\s*}\s*$/);
                const msg = m ? m[1].trim().replace(/\n/g, ' ') : (raw.replace(/\s+/g, ' ').trim());
                resolve({ success: false, message: msg || 'Resposta inválida' });
            }
        });
    });
}

// Mata um processo (endpoint /api/kill e /api/restart-port: semântica kill -9).
// Tenta direto primeiro (processo do próprio usuário dispensa sudo); sem
// permissão, tenta `sudo -n kill -9` (falha rápido sem travar esperando senha).
function killPid(pid) {
    return new Promise(resolve => {
        try {
            process.kill(Number(pid), 'SIGKILL');
            return resolve({ success: true, message: `Processo ${pid} finalizado` });
        } catch (e) {
            if (e.code === 'ESRCH') return resolve({ success: false, message: 'Erro ao matar processo: processo ' + pid + ' não encontrado' });
            if (e.code !== 'EPERM') return resolve({ success: false, message: 'Erro ao matar processo: ' + e.message });
        }
        execFile('sudo', ['-n', 'kill', '-9', String(pid)], { timeout: 10000 }, (err, stdout, stderr) => {
            if (err) {
                const detail = String(stderr || stdout || err.message || '').trim();
                const hint = /password|senha|tty|askpass/i.test(detail)
                    ? 'sem permissão (exige sudo no terminal: sudo kill -9 ' + pid + ')'
                    : detail;
                return resolve({ success: false, message: 'Erro ao matar processo: ' + hint });
            }
            resolve({ success: true, message: `Processo ${pid} finalizado` });
        });
    });
}

// ------------------------------------------------------------- memória/processos

function readMemInfo() {
    const out = {};
    try {
        const txt = fs.readFileSync('/proc/meminfo', 'utf8');
        txt.split('\n').forEach(line => {
            const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
            if (m) out[m[1]] = Number(m[2]) * 1024;
        });
    } catch (e) { /* ignore */ }
    return {
        total: out.MemTotal || 0,
        available: out.MemAvailable || 0,
        cached: out.Cached || 0,
        buffers: out.Buffers || 0,
        swapTotal: out.SwapTotal || 0,
        swapFree: out.SwapFree || 0,
    };
}

function topMemory(limit) {
    const rows = [];
    let zombies = 0;
    let names = [];
    try { names = fs.readdirSync('/proc'); } catch (e) { return { top: [], zombies }; }
    for (const name of names) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        let status = '';
        try { status = fs.readFileSync('/proc/' + pid + '/status', 'utf8'); } catch (e) { continue; }
        const stateM = /^State:\s+(\w)/m.exec(status);
        if (stateM && stateM[1] === 'Z') { zombies++; continue; }
        const rssM = /^VmRSS:\s+(\d+)\s*kB/m.exec(status);
        if (!rssM) continue;
        const nameM = /^Name:\s+(.+)$/m.exec(status);
        const uidM = /^Uid:\s+(\d+)/m.exec(status);
        rows.push({
            pid,
            name: nameM ? nameM[1].trim() : String(pid),
            rss: Number(rssM[1]) * 1024,
            mine: uidM ? Number(uidM[1]) === MY_UID : false,
        });
    }
    rows.sort((a, b) => b.rss - a.rss);
    return { top: rows.slice(0, limit || 10), zombies };
}

function getProcessRss(pid) {
    const st = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
    const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(st);
    if (!m) throw new Error('processo ' + pid + ' não encontrado');
    return Number(m[1]) * 1024;
}

// SIGTERM com SIGKILL de reserva (usado pela aba Otimizar; só processos próprios).
async function killProcess(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 1) throw new Error('PID inválido');
    if (n === process.pid) throw new Error('recusado: é o próprio ControlApps');
    const rss = getProcessRss(n);
    try {
        process.kill(n, 'SIGTERM');
    } catch (e) {
        if (e.code === 'ESRCH') return { freed: rss, message: 'processo ' + n + ' já estava encerrado' };
        if (e.code === 'EPERM') {
            return { freed: 0, permDenied: true, message: 'sem permissão (processo de outro usuário) — use sudo kill -9 ' + n + ' no terminal' };
        }
        throw e;
    }
    await new Promise(r => setTimeout(r, 1500));
    let aliveNow = true;
    try { process.kill(n, 0); } catch (e) { aliveNow = e.code === 'EPERM'; }
    if (aliveNow) {
        try { process.kill(n, 'SIGKILL'); } catch (e) { /* ignore */ }
        await new Promise(r => setTimeout(r, 300));
    }
    return { freed: rss, message: 'processo ' + n + ' encerrado' };
}

async function topCpuProcess() {
    try {
        const { stdout } = await execP('ps', ['-eo', 'pid,user,pcpu,pmem,etimes,comm', '--sort=-pcpu'], 10000);
        let me = '';
        try { me = os.userInfo().username; } catch (e) { me = process.env.USER || ''; }
        const lines = String(stdout).trim().split('\n').slice(1);
        for (const line of lines) {
            const f = line.trim().split(/\s+/);
            if (f.length < 6) continue;
            const pid = Number(f[0]);
            const name = f.slice(5).join(' ');
            if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || name === 'ps' || (parseInt(f[4], 10) || 0) < 60) continue;
            return { pid, user: f[1], pcpu: parseFloat(f[2]) || 0, pmem: parseFloat(f[3]) || 0, name, mine: !!me && f[1] === me };
        }
    } catch (e) { /* ignore */ }
    return null;
}

function failedUnits() {
    return execP('systemctl', ['--failed', '--no-legend', '--plain'], 10000).then(({ stdout }) =>
        String(stdout).split('\n').filter(l => /\.service\b/.test(l)).length
    ).catch(() => 0);
}

function failedLabel(n) { return n + ' unidade(s) systemd com falha'; }
function failedDetail() {
    return 'Serviços que falharam podem ficar tentando de novo e consumir recursos. Veja quais são na aba Serviços (precisam de sudo para corrigir/iniciar).';
}

function maxTempC() {
    let max = 0;
    try {
        for (const name of fs.readdirSync('/sys/class/thermal')) {
            if (!/^thermal_zone\d+$/.test(name)) continue;
            const v = Number(fs.readFileSync('/sys/class/thermal/' + name + '/temp', 'utf8').trim());
            if (Number.isFinite(v) && v > 0 && v < 150000) max = Math.max(max, v / 1000);
        }
    } catch (e) { /* ignore */ }
    return max || null;
}

function uptimeDays() {
    try {
        const s = parseFloat(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
        return Number.isFinite(s) ? s / 86400 : 0;
    } catch (e) { return 0; }
}

function cpuLoad() {
    try {
        const la = fs.readFileSync('/proc/loadavg', 'utf8').trim().split(/\s+/).map(Number);
        return { l1: la[0] || 0, l5: la[1] || 0, l15: la[2] || 0, usagePct: null };
    } catch (e) { return { l1: 0, l5: 0, l15: 0, usagePct: null }; }
}

// ------------------------------------------------------------- disco/logs/cache

function diskUsage(p) {
    return execP('df', ['-B1', '--output=size,used,avail,pcent,target', p], 10000).then(({ stdout }) => {
        const lines = String(stdout).trim().split('\n');
        if (lines.length < 2) return null;
        const f = lines[1].trim().split(/\s+/);
        return { size: Number(f[0]) || 0, used: Number(f[1]) || 0, avail: Number(f[2]) || 0, pct: parseInt(f[3], 10) || 0, mount: f.slice(4).join(' ') };
    }).catch(() => null);
}

function inodeUsage(p) {
    return execP('df', ['-i', '--output=ipcent,target', p], 10000).then(({ stdout }) => {
        const lines = String(stdout).trim().split('\n');
        if (lines.length < 2) return null;
        const f = lines[1].trim().split(/\s+/);
        const pct = parseInt(f[0], 10);
        return Number.isFinite(pct) ? { pct, mount: f.slice(1).join(' ') } : null;
    }).catch(() => null);
}

async function dirSizeFast(root, fallback) {
    const { isDir } = require('./common');
    if (!isDir(root)) return 0;
    try {
        const { stdout } = await execP('du', ['-sB1', root], 30000);
        const n = parseInt(String(stdout).trim().split(/\s+/)[0], 10);
        if (Number.isFinite(n)) return n;
    } catch (e) { /* cai para a varredura em JS */ }
    return fallback ? fallback(root) : 0;
}

async function journalUsage(user) {
    try {
        const args = user ? ['--user', '--disk-usage'] : ['--disk-usage'];
        const { stdout } = await execP('journalctl', args, 15000);
        return humanToBytes(stdout);
    } catch (e) { return 0; }
}

function vacuumJournalUser() {
    return execP('journalctl', ['--user', '--vacuum-size=200M'], 60000);
}

// Categoria informativa de logs do sistema (journal + cache do dnf): nunca apaga.
async function systemLogInfo(dirSize) {
    const [sysBytes] = await Promise.all([journalUsage(false)]);
    const dnfBytes = dirSize && fs.existsSync('/var/cache/dnf') ? dirSize('/var/cache/dnf') : 0;
    if (!sysBytes && !dnfBytes) return null;
    return {
        label: 'Logs do sistema + cache do dnf',
        detail: 'requer sudo — rode no terminal',
        bytes: sysBytes + dnfBytes,
        command: 'sudo journalctl --vacuum-size=200M && sudo dnf clean all',
    };
}

async function freeMemCache() {
    try { await execP('sync', [], 15000); } catch (e) { /* ignore */ }
    try {
        await execP('bash', ['-c', 'echo 3 | sudo -n tee /proc/sys/vm/drop_caches >/dev/null'], 15000);
        return { ok: true, freed: 0, needsSudo: false, command: null, message: 'Cache do sistema liberado (sync + drop_caches)' };
    } catch (e) {
        return {
            ok: false, needsSudo: true, freed: 0,
            command: 'sudo sh -c "sync && echo 3 > /proc/sys/vm/drop_caches"',
            message: 'Liberar o cache do sistema exige sudo. Rode no terminal: sudo sh -c "sync && echo 3 > /proc/sys/vm/drop_caches"',
        };
    }
}

// ------------------------------------------------------------- processos/portas (apps.js)

function procStat(pid) {
    try {
        const txt = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
        const i = txt.lastIndexOf(')');
        if (i < 0) return null;
        const rest = txt.slice(i + 2).split(' ');
        return { ppid: Number(rest[1]), pgrp: Number(rest[2]) };
    } catch (e) { return null; }
}

function collectTree(roots0) {
    const roots = (roots0 || []).filter(p => Number.isFinite(p) && p > 1);
    const children = new Map();
    let names = [];
    try { names = fs.readdirSync('/proc'); } catch (e) { return new Set(roots); }
    for (const n of names) {
        if (!/^\d+$/.test(n)) continue;
        const st = procStat(Number(n));
        if (!st) continue;
        if (!children.has(st.ppid)) children.set(st.ppid, []);
        children.get(st.ppid).push(Number(n));
    }
    const out = new Set();
    const stack = [...roots];
    while (stack.length) {
        const p = stack.pop();
        if (out.has(p) || p === SELF_PID) continue;
        out.add(p);
        (children.get(p) || []).forEach(c => stack.push(c));
    }
    return out;
}

function killTree(roots, force) {
    const sig = force ? 'SIGKILL' : 'SIGTERM';
    const tree = collectTree(roots);
    if (!tree.size) return false;
    let ok = false;
    const myGrp = (procStat(SELF_PID) || {}).pgrp;
    const groups = new Set();
    tree.forEach(p => {
        const st = procStat(p);
        if (st && st.pgrp > 1 && st.pgrp === p) groups.add(st.pgrp);
    });
    groups.forEach(g => {
        if (g === myGrp) return;
        try { process.kill(-g, sig); ok = true; } catch (e) { /* ignore */ }
    });
    tree.forEach(p => {
        if (p === SELF_PID) return;
        try { process.kill(p, sig); ok = true; } catch (e) { /* ignore */ }
    });
    return ok;
}

function listProcesses() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync('/proc'); } catch (e) { return out; }
    for (const name of names) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        let cmd = '';
        try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').filter(Boolean).join(' '); } catch (e) { continue; }
        if (!cmd) continue;
        let cwd = '';
        try { cwd = fs.readlinkSync('/proc/' + pid + '/cwd'); } catch (e) { /* sem permissao */ }
        let unit = '';
        try {
            const cg = fs.readFileSync('/proc/' + pid + '/cgroup', 'utf8');
            const m = cg.match(/([^:\/\s]+\.service)/);
            if (m) unit = m[1];
        } catch (e) { /* ignore */ }
        out.push({ pid, cmd, cwd, exe: '', unit });
    }
    return out;
}

function decodeAddr(hex, v6) {
    try {
        if (!v6) {
            const b = hex.match(/../g).map(h => parseInt(h, 16)).reverse();
            return b.join('.');
        }
        const groups = hex.match(/.{8}/g) || [];
        const bytes = [];
        groups.forEach(g => bytes.push(...(g.match(/../g).map(h => parseInt(h, 16)).reverse())));
        const parts = [];
        for (let i = 0; i < 16; i += 2) parts.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
        let addr = parts.join(':');
        const mapped = addr.match(/^(0+:)*(ffff)$/i);
        if (mapped) return bytes.slice(12).join('.');
        return addr;
    } catch (e) { return ''; }
}

function listListeningPorts() {
    const out = [];
    ['/proc/net/tcp', '/proc/net/tcp6'].forEach(file => {
        let txt = '';
        try { txt = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
        txt.split('\n').slice(1).forEach(line => {
            const f = line.trim().split(/\s+/);
            if (f.length < 10 || f[3] !== '0A') return;
            const [hexIp, hexPort] = f[1].split(':');
            const port = parseInt(hexPort, 16);
            if (!Number.isFinite(port)) return;
            out.push({ port, host: decodeAddr(hexIp, file.endsWith('6')), inode: f[9], pid: 0 });
        });
    });
    return out;
}

// Dono de cada porta via /proc/<pid>/fd -> socket:[inode] (mesma lógica de antes).
function buildPortOwners(ports, procs) {
    const owners = new Map();
    const inodeToPort = new Map();
    (ports || []).forEach(p => {
        if (p.pid) {
            if (!owners.has(p.port)) owners.set(p.port, new Set());
            owners.get(p.port).add(p.pid);
        }
        if (p.inode) inodeToPort.set(p.inode, p.port);
    });
    if (!inodeToPort.size) return owners;
    for (const pr of (procs || [])) {
        let fds;
        try { fds = fs.readdirSync('/proc/' + pr.pid + '/fd'); } catch (e) { continue; }
        for (const fd of fds) {
            let link;
            try { link = fs.readlinkSync('/proc/' + pr.pid + '/fd/' + fd); } catch (e) { continue; }
            const m = /^socket:\[(\d+)\]$/.exec(link);
            if (!m) continue;
            const port = inodeToPort.get(m[1]);
            if (port === undefined) continue;
            if (!owners.has(port)) owners.set(port, new Set());
            owners.get(port).add(pr.pid);
        }
    }
    return owners;
}

// ------------------------------------------------------------- caminhos/shell

function shellSpec() { return { file: 'bash', prefix: ['-c'] }; }
function tmpRoots() { return ['/tmp', '/var/tmp']; }
function tmpLabel(count) { return count + ' arquivo(s) em /tmp e /var/tmp sem uso há mais de 7 dias. Nada fora dessas pastas é tocado.'; }
function allowedRoots() { return [HOME, '/tmp', '/var/tmp']; }
function userCacheRoot() { return path.join(HOME, '.cache'); }
function userCacheDetail() {
    return 'Só a pasta ~/.cache — navegadores e outros apps recriam o que precisam ao abrir. Seus documentos, fotos, downloads e projetos não são tocados.';
}
function npmCacheDir() { return path.join(HOME, '.npm'); }
function pythonCmd() { return 'python3'; }
function venvPythonRel() { return path.join('venv', 'bin', 'python'); }
function venvPipCmd() { return 'venv/bin/pip install -r requirements.txt'; }
function projectsDir(rootDir) { return path.join(path.dirname(rootDir), 'projects'); }
function stopSelfHint() { return 'Use "systemctl --user stop controlapps" ou a aba Serviços.'; }
function hasJournal() { return true; }
function knownCacheDirs() { return []; }

module.exports = {
    id: 'linux', isWindows: false, cpuLoadKind: 'loadavg',
    getSystem, getHardware, getOsName, listServices, controlService, killPid,
    readMemInfo, topMemory, getProcessRss, killProcess, topCpuProcess, getProcessLaunchInfo, spawnProcess,
    failedUnits, failedLabel, failedDetail, maxTempC, uptimeDays, cpuLoad,
    diskUsage, inodeUsage, dirSizeFast, journalUsage, vacuumJournalUser,
    systemLogInfo, freeMemCache, killTree, listProcesses, listListeningPorts,
    buildPortOwners, listZombies, shellSpec, tmpRoots, tmpLabel, allowedRoots,
    userCacheRoot, userCacheDetail, npmCacheDir, pythonCmd, venvPythonRel,
    venvPipCmd, projectsDir, stopSelfHint, hasJournal, knownCacheDirs,
};
