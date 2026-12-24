'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const platform = require('./platform');
const histMod = require('./history');
const { isUnder, samePath } = require('./platform/common');

const HOME = os.homedir();
const IGNORE_DIRS = new Set(['node_modules', '.git', '.cache', '.venv', 'venv', '__pycache__', 'target', 'build', 'dist', '.gradle', '.idea', '.vscode']);
const SENSITIVE_HOME_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.pki'];
const MAX_WALK = 300000;
const SEVEN_DAYS_MS = 7 * 864e5;
const YIELD_EVERY = 250;
const yieldEventLoop = () => new Promise(r => setImmediate(r));

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
function isFile(p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }

function humanToBytes(s) {
    const m = String(s || '').match(/([\d.]+)\s*([KMGT]B?|B)\b/i);
    if (!m) return 0;
    const u = m[2].toUpperCase().replace(/B$/, '') || 'B';
    const mult = { B: 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[u] || 1;
    return Math.round(parseFloat(m[1]) * mult);
}

function execP(cmd, args, timeoutMs) {
    return new Promise((resolve, reject) => {
        execFile(cmd, args || [], { timeout: timeoutMs || 120000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); }
            else resolve({ stdout: stdout || '', stderr: stderr || '' });
        });
    });
}

// Varredura assíncrona sob as raízes (sem seguir symlinks), cedendo o event loop
// periodicamente para o servidor HTTP/WS continuar responsivo durante o scan.
async function walkAsync(roots, opts) {
    const files = [];
    let visited = 0;
    let truncated = false;
    const deadline = Date.now() + ((opts && opts.timeoutMs) || 60000);
    const stack = [...roots];
    while (stack.length) {
        if (visited > MAX_WALK || Date.now() > deadline) { truncated = true; break; }
        const p = stack.pop();
        if (++visited % YIELD_EVERY === 0) await yieldEventLoop();
        let st;
        try { st = await fs.promises.lstat(p); } catch (e) { continue; }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
            if (opts && opts.ignore && opts.ignore.has(path.basename(p)) && !roots.includes(p)) continue;
            let names = [];
            try { names = await fs.promises.readdir(p); } catch (e) { continue; }
            for (const n of names) stack.push(path.join(p, n));
        } else if (st.isFile()) {
            if (!opts || !opts.minSize || st.size >= opts.minSize) {
                files.push({ path: p, size: st.size, mtime: st.mtimeMs });
            }
        }
    }
    return { files, truncated };
}

async function dirSizeAsync(root) {
    if (!isDir(root) && !isFile(root)) return 0;
    let total = 0;
    let visited = 0;
    const stack = [root];
    while (stack.length) {
        if (++visited > MAX_WALK) break;
        if (visited % YIELD_EVERY === 0) await yieldEventLoop();
        const p = stack.pop();
        let st;
        try { st = await fs.promises.lstat(p); } catch (e) { continue; }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
            let names = [];
            try { names = await fs.promises.readdir(p); } catch (e) { continue; }
            for (const n of names) stack.push(path.join(p, n));
        } else if (st.isFile()) {
            total += st.size;
        }
    }
    return total;
}

function dirSize(root) {
    if (!isDir(root) && !isFile(root)) return 0;
    let total = 0;
    let visited = 0;
    const stack = [root];
    while (stack.length) {
        if (++visited > MAX_WALK) break;
        const p = stack.pop();
        let st;
        try { st = fs.lstatSync(p); } catch (e) { continue; }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
            let names = [];
            try { names = fs.readdirSync(p); } catch (e) { continue; }
            for (const n of names) stack.push(path.join(p, n));
        } else if (st.isFile()) {
            total += st.size;
        }
    }
    return total;
}

// ------------------------------------------------------------------ memória
// readMemInfo/topMemory ficam no adapter de plataforma (Linux: /proc;
// Windows: os.* + PowerShell com cache). Ver platform/linux.js|windows.js.

// ------------------------------------------------------------------ disco

async function subdirSizes(dir, minBytes, limit) {
    const out = [];
    let names = [];
    try { names = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return out; }
    for (const e of names) {
        if (!e.isDirectory() || e.isSymbolicLink()) continue;
        const bytes = await dirSizeAsync(path.join(dir, e.name));
        if (bytes >= (minBytes || 0)) out.push({ name: e.name, bytes });
    }
    out.sort((a, b) => b.bytes - a.bytes);
    return out.slice(0, limit || 50);
}

async function oldTmpFiles() {
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    let bytes = 0;
    let count = 0;
    for (const root of platform.tmpRoots()) {
        if (!isDir(root)) continue;
        const { files } = await walkAsync([root], { timeoutMs: 20000 });
        for (const f of files) {
            if (f.mtime < cutoff) { bytes += f.size; count++; }
        }
    }
    return { bytes, count };
}

function journalUsage(user) { return platform.journalUsage(user); }

async function dockerDf() {
    const out = { available: false, images: null, containers: null, volumes: null, buildCache: null };
    try {
        const { stdout } = await execP('docker', ['system', 'df', '--format', '{{json .}}'], 15000);
        out.available = true;
        String(stdout).split('\n').filter(Boolean).forEach(line => {
            try {
                const o = JSON.parse(line);
                const key = String(o.Type || '').toLowerCase().replace(/\s+/g, '-');
                const entry = {
                    total: humanToBytes(o.Size),
                    reclaimable: humanToBytes(o.Reclaimable),
                    count: Number(o.TotalCount) || 0,
                };
                if (key === 'images') out.images = entry;
                else if (key === 'containers') out.containers = entry;
                else if (key === 'local-volumes') out.volumes = entry;
                else if (key === 'build-cache') out.buildCache = entry;
            } catch (e) { /* ignore */ }
        });
    } catch (e) { /* daemon parado */ }
    return out;
}

async function bigFiles() {
    const roots = [];
    let entries = [];
    try { entries = await fs.promises.readdir(HOME, { withFileTypes: true }); } catch (e) { return []; }
    for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        if (platform.isWindows && e.name.toLowerCase() === 'appdata') continue;
        const p = path.join(HOME, e.name);
        if (e.isDirectory()) roots.push(p);
        else if (e.isFile()) roots.push(p);
    }
    const { files } = await walkAsync(roots, { minSize: 100 * 1024 * 1024, ignore: IGNORE_DIRS, timeoutMs: 45000 });
    files.sort((a, b) => b.size - a.size);
    return files.slice(0, 15).map(f => ({ path: f.path, size: f.size }));
}

function hashFile(p) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        const rs = fs.createReadStream(p);
        rs.on('data', c => h.update(c));
        rs.on('end', () => resolve(h.digest('hex')));
        rs.on('error', reject);
    });
}

async function findDuplicates() {
    const roots = ['Downloads', 'Documents', 'Pictures', 'Music', 'Videos', 'projects']
        .map(d => path.join(HOME, d)).filter(isDir);
    if (!roots.length) return { groups: [], truncated: false };
    const { files, truncated } = await walkAsync(roots, { minSize: 1024 * 1024, ignore: IGNORE_DIRS, timeoutMs: 45000 });
    const bySize = new Map();
    for (const f of files) {
        if (!bySize.has(f.size)) bySize.set(f.size, []);
        bySize.get(f.size).push(f.path);
    }
    const groups = [];
    for (const [size, paths] of bySize) {
        if (paths.length < 2) continue;
        const byHash = new Map();
        for (const p of paths) {
            try {
                const h = await hashFile(p);
                if (!byHash.has(h)) byHash.set(h, []);
                byHash.get(h).push(p);
            } catch (e) { /* ignore */ }
        }
        for (const [hash, ps] of byHash) {
            if (ps.length > 1) groups.push({ size, hash: hash.slice(0, 12), paths: ps.sort() });
        }
    }
    groups.sort((a, b) => (b.size * (b.paths.length - 1)) - (a.size * (a.paths.length - 1)));
    return { groups: groups.slice(0, 30), truncated };
}

// ------------------------------------------------------------------ scan

async function scanAll() {
    const mem = await platform.readMemInfo();
    const { top, zombies } = await platform.topMemory(10);
    const categories = [];

    // cache do usuário: Linux = ~/.cache por subdiretório; Windows = caches
    // conhecidos em %LOCALAPPDATA% (navegadores/Discord/Spotify/pip), por caminho absoluto.
    let cacheItems = [];
    if (platform.isWindows) {
        const dirs = platform.knownCacheDirs();
        const sized = await Promise.all(dirs.map(async d => ({ action: 'cachePath', target: d.path, label: d.label, bytes: await dirSizeAsync(d.path) })));
        cacheItems = sized
            .filter(i => i.bytes >= 10 * 1024 * 1024)
            .sort((a, b) => b.bytes - a.bytes)
            .slice(0, 12);
    } else {
        cacheItems = (await subdirSizes(platform.userCacheRoot(), 10 * 1024 * 1024, 12))
            .map(s => ({ action: 'cacheDir', target: s.name, label: s.name, bytes: s.bytes }));
    }
    if (cacheItems.length) {
        categories.push({
            id: 'user-cache',
            label: platform.isWindows ? 'Cache de navegadores e apps' : 'Cache do usuário',
            detail: platform.isWindows
                ? 'caches conhecidos em %LOCALAPPDATA% (recriados ao abrir os apps)'
                : '~/.cache (navegadores e apps recriam ao abrir)',
            bytes: cacheItems.reduce((s, i) => s + i.bytes, 0), actionable: true, items: cacheItems,
        });
    }

    // cache npm
    const npmDir = platform.npmCacheDir();
    if (isDir(npmDir)) {
        const bytes = await dirSizeAsync(npmDir);
        if (bytes > 0) categories.push({ id: 'npm-cache', label: 'Cache do npm', detail: String(npmDir), bytes, actionable: true, action: 'npm' });
    }

    // temporários antigos
    const tmp = await oldTmpFiles();
    categories.push({
        id: 'tmp-old', label: 'Arquivos temporários antigos (+7 dias)', detail: platform.tmpRoots().join(' · '),
        bytes: tmp.bytes, count: tmp.count, actionable: tmp.bytes > 0, action: 'tmp',
    });

    // docker
    const ddf = await dockerDf();
    if (ddf.available) {
        if (ddf.images && ddf.images.reclaimable > 0) {
            categories.push({ id: 'docker-images', label: 'Imagens Docker não usadas', detail: `docker image prune · ${ddf.images.count} imagens no total`, bytes: ddf.images.reclaimable, actionable: true, action: 'dockerImages' });
        }
        if (ddf.buildCache && ddf.buildCache.reclaimable > 0) {
            categories.push({ id: 'docker-builder', label: 'Cache de build do Docker', detail: 'docker builder prune', bytes: ddf.buildCache.reclaimable, actionable: true, action: 'dockerBuilder' });
        }
        if (ddf.volumes && ddf.volumes.reclaimable > 0) {
            categories.push({ id: 'docker-volumes', label: 'Volumes Docker órfãos', detail: 'docker volume prune · volumes sem container', bytes: ddf.volumes.reclaimable, actionable: true, action: 'dockerVolumes' });
        }
    }

    // journal do usuário (vacuum sem sudo) — só Linux
    if (platform.hasJournal()) {
        const journalUserBytes = await journalUsage(true);
        const journalGoal = 200 * 1024 * 1024;
        if (journalUserBytes > journalGoal) {
            categories.push({
                id: 'journal-user', label: 'Journal do usuário', detail: `journalctl --user · meta 200 MB (atual ~${journalUserBytes})`,
                bytes: journalUserBytes - journalGoal, actionable: true, action: 'journalUser',
            });
        }
    }

    // sistema: logs do sistema (Linux: journal + dnf, exige sudo) — só informativo
    const sysInfo = await platform.systemLogInfo(dirSize);
    if (sysInfo) {
        categories.push({
            id: 'system', label: sysInfo.label, detail: sysInfo.detail,
            bytes: sysInfo.bytes, actionable: false, command: sysInfo.command,
        });
    }

    const [big, dups] = await Promise.all([bigFiles(), findDuplicates()]);

    return {
        generatedAt: new Date().toISOString(),
        mem, topMemory: top, zombies,
        categories, bigFiles: big,
        duplicates: dups.groups, duplicatesTruncated: dups.truncated,
        dockerAvailable: ddf.available,
    };
}

// ------------------------------------------------------------------ limpeza

const ALLOWED_ROOTS = platform.allowedRoots();

function validateDeletable(p) {
    if (typeof p !== 'string' || !p) throw new Error('caminho inválido');
    const resolved = path.resolve(p);
    if (samePath(resolved, path.parse(resolved).root) || samePath(resolved, HOME)) throw new Error('caminho recusado');
    let st = null;
    try { st = fs.lstatSync(resolved); } catch (e) { /* não existe: nada a apagar */ }
    if (st && st.isSymbolicLink()) throw new Error('links simbólicos são recusados');
    let realParent;
    try { realParent = fs.realpathSync(path.dirname(resolved)); } catch (e) { realParent = path.dirname(resolved); }
    const candidate = path.join(realParent, path.basename(resolved));
    if (!ALLOWED_ROOTS.some(r => isUnder(candidate, r))) {
        throw new Error('fora das áreas permitidas (' + ALLOWED_ROOTS.join(', ') + ')');
    }
    for (const sensitive of SENSITIVE_HOME_DIRS) {
        if (isUnder(candidate, path.join(HOME, sensitive))) {
            throw new Error('caminho sensível recusado (' + sensitive + ')');
        }
    }
    return candidate;
}

function rmFile(candidate) {
    let st = null;
    try { st = fs.lstatSync(candidate); } catch (e) { return 0; }
    if (!st.isFile()) throw new Error('apenas arquivos podem ser removidos por esta ação');
    const freed = st.size;
    fs.unlinkSync(candidate);
    return freed;
}

function rmPath(candidate) {
    let st = null;
    try { st = fs.lstatSync(candidate); } catch (e) { return 0; }
    const freed = st.isDirectory() ? dirSize(candidate) : st.size;
    fs.rmSync(candidate, { recursive: true, force: true });
    return freed;
}

async function cleanTmpOld() {
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    let freed = 0;
    let count = 0;
    for (const root of platform.tmpRoots()) {
        if (!isDir(root)) continue;
        const { files } = await walkAsync([root], { timeoutMs: 20000 });
        for (const f of files) {
            if (f.mtime >= cutoff) continue;
            try {
                const c = validateDeletable(f.path);
                fs.unlinkSync(c);
                freed += f.size;
                count++;
            } catch (e) { /* ignore */ }
        }
    }
    return { freed, count };
}

function freeMemCache() { return platform.freeMemCache(); }

async function killProcess(pid) { return platform.killProcess(pid); }

async function runDockerPrune(args, kind) {
    const before = await dockerDf();
    await execP('docker', args, 180000);
    const after = await dockerDf();
    const b = kind === 'images' ? before.images : kind === 'builder' ? before.buildCache : before.volumes;
    const a = kind === 'images' ? after.images : kind === 'builder' ? after.buildCache : after.volumes;
    const freed = b && a ? Math.max(0, b.reclaimable - a.reclaimable) : 0;
    return { freed, message: 'docker ' + args.join(' ') + ' concluído' };
}

async function runCleanup(actions) {
    const results = [];
    let totalFreed = 0;
    for (const a of actions) {
        const entry = { type: a.type, target: a.target || null, ok: false, freed: 0, message: '' };
        try {
            if (a.type === 'tmp') {
                const r = await cleanTmpOld();
                entry.ok = true; entry.freed = r.freed;
                entry.message = r.count + ' arquivo(s) temporário(s) removido(s)';
            } else if (a.type === 'cacheDir') {
                if (!/^[A-Za-z0-9._-]+$/.test(String(a.target || '')) || a.target === '.' || a.target === '..') throw new Error('subdiretório inválido');
                entry.freed = rmPath(validateDeletable(path.join(platform.userCacheRoot(), a.target)));
                entry.ok = true; entry.message = 'cache de ' + a.target + ' limpo';
            } else if (a.type === 'cachePath') {
                const allowedCaches = platform.knownCacheDirs().map(d => path.resolve(d.path));
                const resolvedTarget = path.resolve(String(a.target || ''));
                if (!allowedCaches.some(c => samePath(resolvedTarget, c))) throw new Error('cache não reconhecido');
                entry.freed = rmPath(validateDeletable(resolvedTarget));
                entry.ok = true; entry.message = 'cache limpo';
            } else if (a.type === 'npm') {
                entry.freed = rmPath(validateDeletable(platform.npmCacheDir()));
                entry.ok = true; entry.message = 'cache do npm limpo';
            } else if (a.type === 'file' || a.type === 'dup') {
                entry.freed = rmFile(validateDeletable(a.target));
                entry.ok = true; entry.message = 'arquivo removido';
            } else if (a.type === 'dockerImages') {
                const r = await runDockerPrune(['image', 'prune', '-f'], 'images');
                entry.ok = true; entry.freed = r.freed; entry.message = r.message;
            } else if (a.type === 'dockerBuilder') {
                const r = await runDockerPrune(['builder', 'prune', '-f'], 'builder');
                entry.ok = true; entry.freed = r.freed; entry.message = r.message;
            } else if (a.type === 'dockerVolumes') {
                const r = await runDockerPrune(['volume', 'prune', '-f'], 'volumes');
                entry.ok = true; entry.freed = r.freed; entry.message = r.message;
            } else if (a.type === 'journalUser') {
                const before = await journalUsage(true);
                await platform.vacuumJournalUser();
                const after = await journalUsage(true);
                entry.ok = true; entry.freed = Math.max(0, before - after);
                entry.message = 'journal do usuário reduzido';
            } else if (a.type === 'killPid') {
                const r = await killProcess(a.target);
                entry.ok = !r.permDenied;
                entry.freed = r.freed || 0;
                entry.message = r.message;
            } else if (a.type === 'memCache') {
                const r = await freeMemCache();
                entry.ok = r.ok; entry.freed = 0; entry.needsSudo = !!r.needsSudo;
                entry.command = r.command || undefined; entry.message = r.message;
            } else {
                throw new Error('tipo de ação desconhecido: ' + a.type);
            }
        } catch (e) {
            entry.message = e.message || String(e);
        }
        totalFreed += entry.freed || 0;
        results.push(entry);
    }
    return { results, totalFreed };
}

// ------------------------------------------------------------------ insights
// Regras locais sobre dados já coletados (memória, disco, Docker, journal,
// CPU, térmica, unidades). Sem IA externa: funciona offline e sem dependências.
// Os insights NUNCA apagam nada sozinhos: apenas direcionam para a aba
// correspondente, onde cada ação pede confirmação individual. Itens marcados
// como "seguro" só tocam caches recriáveis, temporários antigos, logs além
// da meta e itens Docker não usados — nunca documentos/projetos/arquivos
// pessoais. Itens "atencao" exigem conferir antes (ex.: fechar o app salvando
// o trabalho, ou volumes Docker órfãos que podem conter dados).

function fmtB(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(1).replace('.', ',') + ' GB';
    if (n >= 1e6) return (n / 1e6).toFixed(0) + ' MB';
    if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB';
    return n + ' B';
}

// Sinais de disco/CPU/térmica/unidades: delegados ao adapter de plataforma.
function diskUsage(p) { return platform.diskUsage(p); }
function inodeUsage(p) { return platform.inodeUsage(p); }
function dirSizeFast(root) { return platform.dirSizeFast(root, dirSizeAsync); }
function topCpuProcess() { return platform.topCpuProcess(); }
function failedUnits() { return platform.failedUnits(); }
function maxTempC() { return platform.maxTempC(); }
function uptimeDays() { return platform.uptimeDays(); }

let insightsCache = { t: 0, data: null };

async function insights(force) {
    if (!force && insightsCache.data && Date.now() - insightsCache.t < 55000) return insightsCache.data;
    const out = [];
    let score = 100;
    const deduct = n => { score -= n; };
    const push = (level, title, detail, tab, actionLabel, opts) => {
        const o = opts || {};
        out.push({
            level, title, detail,
            tab: tab || null, actionLabel: actionLabel || null,
            safety: o.safety || 'informativo',       // seguro | atencao | informativo
            impact: o.impact || 'baixo',             // alto | medio | baixo
            gainBytes: o.gainBytes || 0,             // espaço/RAM estimável (0 = não estimável)
            filter: o.filter || null,                // destino filtrado ao clicar (frontend aplica)
        });
    };

    const cores = (os.cpus() || []).length || 1;
    const [du, inodes, ddf, jU, jS, cpuTop, failed, cpuL] = await Promise.all([
        diskUsage(HOME), inodeUsage(HOME), dockerDf(),
        journalUsage(true), journalUsage(false), topCpuProcess(), failedUnits(), platform.cpuLoad(),
    ]);

    // ------------------------------------------------------------ memória
    const mem = await platform.readMemInfo();
    const { top, zombies } = await platform.topMemory(3);
    if (mem.total > 0) {
        const availPct = mem.available / mem.total;
        if (availPct < 0.15) {
            deduct(30);
            push('crit', 'Memória disponível crítica', fmtB(mem.available) + ' livres de ' + fmtB(mem.total) + '. Feche aplicativos que não está usando (salvando o trabalho antes) ou encerre processos pesados na aba Otimizar.', 'optimize', 'Otimizar memória', { safety: 'atencao', impact: 'alto', filter: { kind: 'memoryInfo' } });
        } else if (availPct < 0.25) {
            deduct(15);
            push('warn', 'Memória disponível baixa', fmtB(mem.available) + ' livres de ' + fmtB(mem.total) + ' (' + Math.round(availPct * 100) + '%). Feche abas/apps não usados ou veja os maiores processos na aba Otimizar.', 'optimize', 'Ver consumo', { safety: 'atencao', impact: 'medio', filter: { kind: 'memoryInfo' } });
        }
        const t0 = top[0];
        if (t0 && t0.rss > mem.total * 0.15) {
            const pct = Math.round(t0.rss / mem.total * 100);
            deduct(pct > 25 ? 10 : 5);
            push(pct > 25 ? 'crit' : 'warn', t0.name + ' consome ' + pct + '% da RAM',
                fmtB(t0.rss) + ' (PID ' + t0.pid + '). Se não estiver usando, feche o aplicativo salvando o trabalho antes — encerrar pelo botão pode perder alterações não salvas.',
                'optimize', 'Ver na Otimizar',
                { safety: t0.mine ? 'atencao' : 'informativo', impact: pct > 25 ? 'alto' : 'medio', gainBytes: t0.rss, filter: { kind: 'pid', pid: t0.pid, name: t0.name } });
        }
    }
    if (mem.swapTotal > 0) {
        const swapUsedPct = (mem.swapTotal - mem.swapFree) / mem.swapTotal;
        if (swapUsedPct > 0.8) {
            deduct(12);
            push('warn', 'Uso muito alto de swap/pagefile', fmtB(mem.swapTotal - mem.swapFree) + ' de ' + fmtB(mem.swapTotal) + ' em swap — sinal forte de pressão de memória. Feche aplicativos pesados (salvando antes) para voltar à RAM.', 'optimize', 'Ver memória', { safety: 'atencao', impact: 'alto', filter: { kind: 'memoryInfo' } });
        } else if (swapUsedPct > 0.5) {
            deduct(7);
            push('warn', 'Uso alto de swap/pagefile', fmtB(mem.swapTotal - mem.swapFree) + ' de ' + fmtB(mem.swapTotal) + ' em swap — sinal de pressão de memória.', 'optimize', 'Ver memória', { safety: 'atencao', impact: 'medio', filter: { kind: 'memoryInfo' } });
        }
    }
    if (zombies > 0) {
        deduct(2);
        push('info', zombies + ' processo(s) zumbi(s)', 'Não ocupam RAM nem afetam o desempenho diretamente, mas indicam processos-pai que não os coletaram. Reiniciar o aplicativo pai costuma resolvê-los.', 'services', 'Ver zumbis', { safety: 'informativo', impact: 'baixo', filter: { kind: 'zombie' } });
    }

    // ------------------------------------------------------------ CPU
    // Linux: loadavg real. Windows: sem loadavg, usa % de CPU (instância e
    // média sustentada do histórico em memória) — limiares equivalentes.
    {
        const l1 = cpuL && Number.isFinite(cpuL.l1) ? cpuL.l1 : 0;
        const l15 = cpuL && Number.isFinite(cpuL.l15) ? cpuL.l15 : 0;
        const r1 = l1 / cores;
        const r15 = l15 / cores;
        if (platform.cpuLoadKind === 'usage') {
            const u1 = Math.round(r1 * 100);
            const u15 = Math.round(r15 * 100);
            if (r15 >= 0.9 || u1 >= 98) {
                deduct(15);
                push('crit', 'Uso de CPU crítico e sustentado', 'CPU em ~' + u1 + '% agora e ~' + u15 + '% em média nas últimas amostras — quase saturada. Identifique o processo mais pesado em Serviços.', 'services', 'Ver em Serviços', { safety: 'atencao', impact: 'alto', filter: { kind: 'search', text: cpuTop ? cpuTop.name : '' } });
            } else if (r15 >= 0.8 || r1 >= 0.9) {
                deduct(r15 >= 0.85 ? 12 : 8);
                push('warn', 'Uso de CPU alto e sustentado', 'CPU em ~' + u1 + '% agora, ~' + u15 + '% em média sustentada. Se não for uma compilação rápida, feche abas/apps não usados — veja os maiores consumidores em Serviços.', 'services', 'Ver em Serviços', { safety: 'atencao', impact: 'alto', filter: { kind: 'search', text: cpuTop ? cpuTop.name : '' } });
            }
        } else if (r1 >= 2 || r15 >= 2) {
            deduct(15);
            push('crit', 'Carga da CPU crítica', 'Load ' + l1.toFixed(1) + ' (1 min) / ' + l15.toFixed(1) + ' (15 min) em ' + cores + ' núcleos — há mais trabalho enfileirado do que a máquina aguenta. Identifique o processo mais pesado em Serviços.', 'services', 'Ver em Serviços', { safety: 'atencao', impact: 'alto', filter: { kind: 'search', text: cpuTop ? cpuTop.name : '' } });
        } else if (r1 >= 1.5 || r15 >= 1.25) {
            deduct(r15 >= 1.5 ? 12 : 8);
            push('warn', r15 >= 1.25 && r15 >= r1 ? 'Carga da CPU sustentada alta' : 'Carga da CPU alta',
                'Load ' + l1.toFixed(1) + ', ' + l15.toFixed(1) + ' (15 min) em ' + cores + ' núcleos. Se for sustentada (não uma compilação rápida), feche abas/apps não usados — veja os maiores consumidores em Serviços.', 'services', 'Ver em Serviços', { safety: 'atencao', impact: 'alto', filter: { kind: 'search', text: cpuTop ? cpuTop.name : '' } });
        }
    }
    if (cpuTop && cpuTop.pcpu >= 70) {
        const saturating = cpuTop.pcpu >= cores * 100 * 0.6;
        deduct(saturating ? 10 : 5);
        push(saturating ? 'crit' : 'warn', cpuTop.name + ' lidera o uso de CPU',
            '~' + Math.round(cpuTop.pcpu) + '% de um núcleo em média desde o início do processo (PID ' + cpuTop.pid + '). Se não estiver usando agora, feche-o salvando o trabalho antes; no Dashboard (Top Processos por CPU) dá para confirmar o consumo atual.', 'dashboard', 'Ver no Dashboard',
            { safety: cpuTop.mine ? 'atencao' : 'informativo', impact: saturating ? 'alto' : 'medio', filter: { kind: 'pid', pid: cpuTop.pid, name: cpuTop.name } });
    }

    // ------------------------------------------------------------ disco / inodes
    if (du && du.size > 0) {
        if (du.pct >= 95) {
            deduct(25);
            push('crit', 'Disco quase cheio', du.pct + '% usado (' + fmtB(du.used) + ' de ' + fmtB(du.size) + ' em ' + du.mount + '). Comece pelos itens seguros da aba Otimizar (caches e temporários); arquivos grandes/duplicados só após conferir um a um — nada é apagado sozinho.', 'optimize', 'Limpar disco', { safety: 'atencao', impact: 'alto', filter: { kind: 'optimizeCategory', ids: ['user-cache', 'npm-cache', 'tmp-old'] } });
        } else if (du.pct >= 90) {
            deduct(15);
            push('warn', 'Disco quase cheio', du.pct + '% usado (' + fmtB(du.avail) + ' livres em ' + du.mount + '). Libere espaço pelos itens seguros da aba Otimizar antes que vire problema.', 'optimize', 'Limpar disco', { safety: 'atencao', impact: 'alto', filter: { kind: 'optimizeCategory', ids: ['user-cache', 'npm-cache', 'tmp-old'] } });
        } else if (du.pct >= 85) {
            deduct(8);
            push('warn', 'Disco se aproximando do limite', du.pct + '% usado (' + fmtB(du.avail) + ' livres). Libere espaço pelos itens seguros da aba Otimizar.', 'optimize', 'Limpar disco', { safety: 'atencao', impact: 'medio', filter: { kind: 'optimizeCategory', ids: ['user-cache', 'npm-cache', 'tmp-old'] } });
        }
    }
    if (inodes && inodes.pct >= 80) {
        deduct(inodes.pct >= 90 ? 10 : 5);
        push('warn', 'Inodes do disco em ' + inodes.pct + '%', 'Quase sem espaço para novos arquivos em ' + inodes.mount + ' (muitos arquivos pequenos). Prefira limpar caches/temporários na aba Otimizar e revise pastas com milhares de arquivos pequenos antes de apagar qualquer coisa.', 'optimize', 'Ver Otimizar', { safety: 'atencao', impact: inodes.pct >= 90 ? 'alto' : 'medio', filter: { kind: 'optimizeCategory', ids: ['user-cache', 'npm-cache', 'tmp-old'] } });
    }

    // ------------------------------------------------------------ térmica / uptime / unidades
    const temp = maxTempC();
    if (temp !== null && temp >= 75) {
        deduct(temp >= 90 ? 15 : temp >= 80 ? 10 : 5);
        push(temp >= 90 ? 'crit' : 'warn', 'Temperatura alta: ' + Math.round(temp) + ' °C',
            'Acima de ~75 °C a CPU pode reduzir o desempenho (throttling). Verifique se as saídas de ar estão livres, feche processos pesados em Serviços e veja os sensores na aba Hardware.', 'hardware', 'Ver hardware', { safety: 'informativo', impact: temp >= 90 ? 'alto' : 'medio', filter: { kind: 'hardwareSection', id: 'hw-thermal' } });
    }
    const upDays = uptimeDays();
    if (upDays > 21) {
        deduct(upDays > 45 ? 5 : 2);
        push(upDays > 45 ? 'warn' : 'info', 'Máquina ligada há ' + Math.round(upDays) + ' dias',
            'Reiniciar quando for conveniente libera memória fragmentada e aplica atualizações pendentes. Salve tudo antes — não há pressa se estiver tudo funcionando.', null, null, { safety: 'atencao', impact: 'baixo' });
    }
    // ------------------------------------------------------------ alertas sustentados (histórico do servidor)
    for (const al of histMod.sustainedAlerts(histMod.getSamples())) {
        if (al.kind === 'both') {
            deduct(12);
            push('crit', 'Pressão sustentada de CPU e memória', 'Médias de ~' + al.avg + '% de CPU e ~' + al.avgMem + '% de memória nos últimos ' + al.mins + ' min — fechando abas/apps pesados costuma resolver. Veja o histórico no Dashboard.', 'dashboard', 'Ver no Dashboard', { safety: 'atencao', impact: 'alto', filter: { kind: 'card', cls: 'cpu' } });
        } else if (al.kind === 'cpu') {
            deduct(al.level === 'crit' ? 15 : 8);
            push(al.level, 'CPU sustentada em ~' + al.avg + '%', 'Média de ~' + al.avg + '% de CPU nos últimos ' + al.mins + ' min de histórico — não foi um pico rápido. Identifique o processo mais pesado no Dashboard.', 'dashboard', 'Ver no Dashboard', { safety: 'atencao', impact: 'alto', filter: { kind: 'card', cls: 'cpu' } });
        } else if (al.kind === 'mem') {
            deduct(8);
            push('warn', 'Memória sustentada em ~' + al.avg + '%', 'Média de ~' + al.avg + '% de memória nos últimos ' + al.mins + ' min de histórico. Veja os maiores processos no Otimizar.', 'optimize', 'Otimizar memória', { safety: 'atencao', impact: 'alto', filter: { kind: 'memoryInfo' } });
        }
    }
    if (failed > 0) {
        deduct(5);
        push('warn', platform.failedLabel(failed), platform.failedDetail(), 'services', 'Ver serviços', { safety: 'informativo', impact: 'medio', filter: { kind: 'failedUnits' } });
    }

    // ------------------------------------------------------------ ganhos seguros de disco
    // (só entram em safeReclaimBytes itens que não tocam dados seus)
    let userCacheBytes;
    if (platform.isWindows) {
        const dirs = platform.knownCacheDirs();
        userCacheBytes = (await Promise.all(dirs.map(d => dirSizeFast(d.path)))).reduce((s2, n) => s2 + (n || 0), 0);
    } else {
        userCacheBytes = await dirSizeFast(platform.userCacheRoot());
    }
    const npmBytes = await dirSizeFast(platform.npmCacheDir());
    if (userCacheBytes >= 1e9) {
        deduct(userCacheBytes >= 5e9 ? 5 : userCacheBytes >= 3e9 ? 3 : 1);
        push('info', 'Cache do usuário: ' + fmtB(userCacheBytes) + ' liberáveis', platform.userCacheDetail(), 'optimize', 'Limpar cache', { safety: 'seguro', impact: userCacheBytes >= 3e9 ? 'medio' : 'baixo', gainBytes: userCacheBytes, filter: { kind: 'optimizeCategory', ids: ['user-cache'] } });
    }
    if (npmBytes >= 500e6) {
        push('info', 'Cache do npm: ' + fmtB(npmBytes) + ' liberáveis', 'Só o cache do npm (' + platform.npmCacheDir() + '); o npm baixa de novo o que for necessário. Nenhum projeto é alterado.', 'optimize', 'Limpar cache do npm', { safety: 'seguro', impact: 'baixo', gainBytes: npmBytes, filter: { kind: 'optimizeCategory', ids: ['npm-cache'] } });
    }

    const tmp = await oldTmpFiles().catch(() => ({ bytes: 0, count: 0 }));
    if (tmp.bytes >= 100e6) {
        push('info', 'Temporários antigos: ' + fmtB(tmp.bytes) + ' liberáveis', platform.tmpLabel(tmp.count), 'optimize', 'Limpar temporários', { safety: 'seguro', impact: 'baixo', gainBytes: tmp.bytes, filter: { kind: 'optimizeCategory', ids: ['tmp-old'] } });
    }

    if (ddf.available) {
        const dockerSafe = (ddf.images ? ddf.images.reclaimable : 0) + (ddf.buildCache ? ddf.buildCache.reclaimable : 0);
        const dockerVol = ddf.volumes ? ddf.volumes.reclaimable : 0;
        if (dockerSafe + dockerVol >= 1e9) deduct(dockerSafe + dockerVol >= 5e9 ? 8 : dockerSafe + dockerVol >= 2e9 ? 5 : 2);
        if (dockerSafe >= 1e9) {
            push('info', 'Docker não usado: ' + fmtB(dockerSafe) + ' liberáveis', 'Imagens sem container e cache de build antigos (docker prune) — containers em execução e seus dados não são afetados.', 'optimize', 'Limpar no Otimizar', { safety: 'seguro', impact: 'medio', gainBytes: dockerSafe, filter: { kind: 'optimizeCategory', ids: ['docker-images', 'docker-builder'] } });
        }
        if (dockerVol >= 1e9) {
            push('info', 'Volumes Docker órfãos: ' + fmtB(dockerVol), 'Volumes sem nenhum container podem conter dados de projetos já removidos. Confira na aba Otimizar antes de aceitar — por isso NÃO entram no total seguro.', 'optimize', 'Revisar volumes', { safety: 'atencao', impact: 'medio', gainBytes: dockerVol, filter: { kind: 'optimizeCategory', ids: ['docker-volumes'] } });
        }
    }

    const journalGoal = 200 * 1024 * 1024;
    const jUExcess = Math.max(0, jU - journalGoal);
    if (platform.hasJournal() && jUExcess >= 500e6) {
        push('info', 'Logs do usuário: ' + fmtB(jUExcess) + ' liberáveis', 'O journal do usuário pode ser reduzido à meta de 200 MB na aba Otimizar (sem sudo); os logs mais recentes são mantidos.', 'optimize', 'Otimizar logs', { safety: 'seguro', impact: 'baixo', gainBytes: jUExcess, filter: { kind: 'optimizeCategory', ids: ['journal-user'] } });
    }
    if (platform.hasJournal() && jS > 1e9) {
        deduct(jS >= 3e9 ? 3 : 1);
        push(jS >= 3e9 ? 'warn' : 'info', 'Logs do sistema ocupando ' + fmtB(jS), 'Reduzir exige sudo: na aba Otimizar há o comando pronto (journalctl --vacuum-size=200M). Nenhum log recente é apagado.', 'optimize', 'Ver comando', { safety: 'atencao', impact: 'baixo', gainBytes: Math.max(0, jS - journalGoal), filter: { kind: 'optimizeCategory', ids: ['system'] } });
    }

    const weight = { crit: 2, warn: 1, info: 0 };
    const impactW = { alto: 3, medio: 2, baixo: 1 };
    out.sort((a, b) =>
        (weight[b.level] - weight[a.level]) ||
        ((impactW[b.impact] || 0) - (impactW[a.impact] || 0)) ||
        ((b.gainBytes || 0) - (a.gainBytes || 0)));
    const safeReclaimBytes = out.filter(i => i.safety === 'seguro').reduce((s, i) => s + (i.gainBytes || 0), 0);
    const attentionReclaimBytes = out.filter(i => i.safety === 'atencao').reduce((s, i) => s + (i.gainBytes || 0), 0);
    const data = {
        generatedAt: new Date().toISOString(),
        score: Math.max(0, Math.min(100, Math.round(score))),
        summary: {
            safeReclaimBytes,
            attentionReclaimBytes,
            critCount: out.filter(i => i.level === 'crit').length,
            warnCount: out.filter(i => i.level === 'warn').length,
        },
        safetyNote: 'Nenhum insight apaga arquivos sozinho: toda limpeza acontece na aba Otimizar, item a item, com confirmação.',
        insights: out.slice(0, 6),
    };
    insightsCache = { t: Date.now(), data };
    return data;
}

module.exports = { scanAll, runCleanup, insights, validateDeletable, sustainedAlerts: histMod.sustainedAlerts };
