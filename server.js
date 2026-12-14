const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const apps = require('./apps');
const smart = require('./smart');
const platform = require('./platform');

const PORT = parseInt(process.env.CONTROLAPPS_PORT || '5555', 10);
const HOST = process.env.CONTROLAPPS_HOST || '127.0.0.1';
// Token opcional de autenticação para as APIs (CONTROLAPPS_TOKEN). Sem ele, o
// comportamento padrão continua: só quem roda na própria máquina usa (127.0.0.1).
const TOKEN = process.env.CONTROLAPPS_TOKEN || '';
const CONTROL_PATHS = new Set(['/api/kill', '/api/restart-port', '/api/control', '/api/docker-control', '/api/apps-control', '/api/optimize/run', '/api/terminal/run']);
const RATE_LIMIT = 30, RATE_WINDOW_MS = 60000;
// Histórico de CPU/memória compartilhado com os insights (history.js).
const history = require('./history');
function recordSample(data) {
    return history.recordSample(Number(data && data.cpu && data.cpu.usage) || 0, Number(data && data.memory && data.memory.percent) || 0);
}

function csvEscape(v) {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
async function buildReportCsv() {
    const [sys, lst, ins] = await Promise.all([
        platform.getSystem().catch(() => ({})),
        platform.listServices().catch(() => ({ listening: [], systemd: [], zombies: [] })),
        smart.insights(false).catch(() => ({})),
    ]);
    const rows = [['secao', 'chave', 'valor']];
    const add = (sec, k, v) => rows.push([sec, k, v]);
    add('sistema', 'gerado_em', new Date().toISOString());
    add('sistema', 'hostname', sys.hostname); add('sistema', 'os', sys.os); add('sistema', 'kernel', sys.kernel); add('sistema', 'uptime', sys.uptime);
    add('cpu', 'model', sys.cpu && sys.cpu.model); add('cpu', 'cores', sys.cpu && sys.cpu.cores);
    add('cpu', 'usage_percent', sys.cpu && sys.cpu.usage); add('cpu', 'load1', sys.cpu && sys.cpu.load1);
    add('cpu', 'load5', sys.cpu && sys.cpu.load5); add('cpu', 'load15', sys.cpu && sys.cpu.load15);
    add('memoria', 'total_mb', sys.memory && sys.memory.total); add('memoria', 'used_mb', sys.memory && sys.memory.used);
    add('memoria', 'percent', sys.memory && sys.memory.percent);
    add('memoria', 'swap_total_mb', sys.memory && sys.memory.swap_total); add('memoria', 'swap_used_mb', sys.memory && sys.memory.swap_used);
    add('disco', 'total', sys.disk && sys.disk.total); add('disco', 'used', sys.disk && sys.disk.used);
    add('disco', 'available', sys.disk && sys.disk.available); add('disco', 'percent', sys.disk && sys.disk.percent);
    (sys.network || []).forEach(n => add('rede', n.name, JSON.stringify(n)));
    ((lst && lst.listening) || []).forEach(p => add('porta', p.port, (p.name || '') + ' pid=' + (p.pid || '') + ' ' + (p.addr || '') + ' ' + (p.scope || '') + ' ' + (p.owner || '')));
    ((lst && lst.systemd) || []).forEach(p => add('servico', p.name, (p.status || '') + ' ' + (p.scope || '') + ' ' + (p.desc || '')));
    ((lst && lst.zombies) || []).forEach(z => add('zumbi', z.pid, (z.name || '') + ' pai=' + (z.ppid || '')));
    (sys.top_cpu || []).forEach(p => add('top_cpu', p.pid, (p.name || '') + ' cpu=' + p.cpu + '% mem=' + p.mem + '%'));
    (sys.top_mem || []).forEach(p => add('top_mem', p.pid, (p.name || '') + ' cpu=' + p.cpu + '% mem=' + p.mem + '%'));
    if (ins && typeof ins.score === 'number') add('insights', 'score', ins.score);
    ((ins && ins.insights) || []).forEach(i => add('insight', i.level, i.title + ' [' + (i.safety || '') + '] ' + (i.detail || '')));
    return rows.map(r => r.map(csvEscape).join(',')).join('\n') + '\n';
}
const rateHits = new Map();

function tokenMatches(got) {
    if (!TOKEN || !got) return false;
    const a = Buffer.from(String(got)), b = Buffer.from(TOKEN);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function authorized(req) {
    if (!TOKEN) return true;
    const h = String(req.headers.authorization || '');
    if (h.startsWith('Bearer ') && tokenMatches(h.slice(7))) return true;
    return tokenMatches(req.headers['x-controlapps-token'] || '');
}
function isRateLimited(req) {
    if (req.method !== 'POST') return false;
    let p = req.url || '';
    try { p = new URL(p, 'http://localhost').pathname; } catch (e) { /* usa cru */ }
    if (!CONTROL_PATHS.has(p)) return false;
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
    const now = Date.now();
    const arr = (rateHits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
    if (arr.length >= RATE_LIMIT) { rateHits.set(ip, arr); return true; }
    arr.push(now); rateHits.set(ip, arr);
    return false;
}
// Log de ações de controle em .run/actions.log (uma linha JSON por ação).
function logAction(req, action, detail, ok) {
    try {
        const dir = path.join(__dirname, '.run');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'actions.log');
        try { if (fs.statSync(file).size > 1000000) fs.writeFileSync(file, ''); } catch (e) { /* novo */ }
        const ip = (req.socket && req.socket.remoteAddress) || '';
        fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ip, action, detail, ok: !!ok }) + '\n');
    } catch (e) { /* ignore */ }
}
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json',
    '.sh': 'text/plain',
    '.bat': 'text/plain',
    '.cmd': 'text/plain',
    '.ps1': 'text/plain',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
};

const sleepMs = ms => new Promise(r => setTimeout(r, ms));

// Reinicia de verdade: captura o comando atual do processo, encerra e sobe de
// novo igual, conferindo se a porta volta a escutar (ou se o PID novo vive).
async function restartProcess(pid, requestedPort) {
    const n = Number(pid);
    let info = null;
    try { info = await platform.getProcessLaunchInfo(n); } catch (e) { /* sem leitura: só encerra */ }
    let ports = [];
    try {
        const lst = await platform.listListeningPorts();
        ports = (lst || []).filter(p => Number(p.pid) === n).map(p => Number(p.port));
    } catch (e) { /* ignore */ }
    if (Number.isFinite(Number(requestedPort)) && Number(requestedPort) > 0) ports = [...new Set([Number(requestedPort), ...ports])];
    ports = ports.filter(p => Number.isFinite(p) && p > 0);

    const killed = await platform.killPid(n);
    if (!killed.success) return killed;
    if (!info) {
        return { success: true, message: `Processo ${n} encerrado (não foi possível identificar o comando para religar; reinicie manualmente)` };
    }
    await sleepMs(800);
    let child;
    try {
        const logFile = path.join(__dirname, '.run', 'restarts.log');
        try { fs.mkdirSync(path.join(__dirname, '.run'), { recursive: true }); } catch (e) { /* ignore */ }
        child = platform.spawnProcess(info, logFile);
    } catch (e) {
        return { success: false, message: `Processo ${n} encerrado, mas falhou ao reiniciar: ${e.message}. Reinicie manualmente.` };
    }
    const newPid = child.pid;
    if (ports.length) {
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
            await sleepMs(400);
            try {
                const lst = await platform.listListeningPorts();
                if ((lst || []).some(p => ports.includes(Number(p.port)))) {
                    return { success: true, message: `Processo ${n} reiniciado (novo PID ${newPid}, porta ${ports[0]} de volta)` };
                }
            } catch (e) { /* tenta de novo */ }
        }
        return { success: false, message: `Processo ${n} encerrado e novo processo ${newPid} iniciado, mas a porta ${ports[0]} não voltou a escutar em 6s. Verifique o log em .run/restarts.log` };
    }
    await sleepMs(500);
    try {
        await platform.getProcessLaunchInfo(newPid);
    } catch (e) {
        return { success: false, message: `Processo ${n} encerrado, mas o novo processo ${newPid} não permaneceu rodando. Verifique .run/restarts.log` };
    }
    return { success: true, message: `Processo ${n} reiniciado (novo PID ${newPid})` };
}

// ------------------------------------------------------------ multi-servidor
// Config local (servers.local.json, ignorado pelo git) com outras instâncias
// do ControlApps para monitorar daqui. O proxy só aceita IDs configurados
// (nada de URL arbitrária vinda do pedido).
function loadServersConfig() {
    let cfg = null;
    for (const f of ['servers.local.json', 'servers.json']) {
        try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8')); break; } catch (e) { /* próximo */ }
    }
    const list = Array.isArray(cfg) ? cfg : (cfg && Array.isArray(cfg.servers) ? cfg.servers : []);
    const out = [];
    const used = new Set();
    list.forEach(sv => {
        if (!sv || typeof sv.name !== 'string' || typeof sv.url !== 'string') return;
        let u;
        try { u = new URL(sv.url); } catch (e) { return; }
        if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return;
        let id = sv.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'servidor';
        let base = id, n = 2;
        while (used.has(id)) id = base + '-' + (n++);
        used.add(id);
        out.push({ id, name: sv.name, url: u.toString().replace(/\/$/, ''), token: typeof sv.token === 'string' ? sv.token : '' });
    });
    return out;
}

async function proxyServerSystem(id) {
    const target = loadServersConfig().find(x => x.id === id);
    if (!target) return { status: 404, body: { error: 'servidor não configurado: ' + id } };
    try {
        const headers = {};
        if (target.token) headers.Authorization = 'Bearer ' + target.token;
        const resp = await fetch(target.url + '/api/system', { headers, signal: AbortSignal.timeout(8000) });
        const text = await resp.text();
        if (!resp.ok) return { status: 502, body: { error: 'servidor ' + target.name + ' respondeu HTTP ' + resp.status, detail: text.slice(0, 200) } };
        const data = JSON.parse(text);
        data.serverName = target.name;
        return { status: 200, body: data };
    } catch (e) {
        return { status: 502, body: { error: 'não foi possível alcançar ' + target.name + ' (' + target.url + '): ' + e.message } };
    }
}

// ------------------------------------------------------------ terminal web (desligado por padrão)
// Só com CONTROLAPPS_TERMINAL=1 **e** CONTROLAPPS_TOKEN definida: roda o
// comando via shell do SO com timeout e captura limitada da saída.
const TERMINAL_ENABLED = process.env.CONTROLAPPS_TERMINAL === '1';
function runTerminalCommand(command) {
    return new Promise(resolve => {
        const spec = platform.shellSpec();
        execFile(spec.file, [...spec.prefix, command], { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true, cwd: process.cwd() }, (err, stdout, stderr) => {
            resolve({
                success: !err,
                exitCode: err ? (typeof err.code === 'number' ? err.code : null) : 0,
                stdout: String(stdout || '').slice(0, 20000),
                stderr: String(stderr || '').slice(0, 20000),
                message: err ? (err.killed ? 'tempo limite excedido (30s)' : 'comando falhou') : 'ok',
            });
        });
    });
}

// ------------------------------------------------------------ WebSocket mínimo (/ws)
// Push de "tick" a cada 5s para o Dashboard atualizar sem polling próprio.
// Handshake RFC6455 com crypto do stdlib; frames do cliente só para close/ping.
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsFrame(text, opcode) {
    const payload = Buffer.from(String(text), 'utf8');
    let header;
    if (payload.length < 126) header = Buffer.from([0x80 | (opcode || 1), payload.length]);
    else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | (opcode || 1); header[1] = 126; header.writeUInt16BE(payload.length, 2); }
    else { header = Buffer.alloc(10); header[0] = 0x80 | (opcode || 1); header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
    return Buffer.concat([header, payload]);
}

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
    }

    if (String(req.url || '').startsWith('/api/')) {
        if (!authorized(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'não autorizado: defina CONTROLAPPS_TOKEN no servidor e informe o token no botão Token da interface' }));
            return;
        }
        if (isRateLimited(req)) {
            res.writeHead(429, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Muitas ações em pouco tempo. Aguarde alguns segundos e tente novamente.' }));
            return;
        }
    }

    if (req.url === '/api/system') {
        platform.getSystem().then(data => {
            data.history = recordSample(data);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        }).catch(err => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
        });
        return;
    }

    if (req.url === '/api/hardware') {
        platform.getHardware().then(data => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        }).catch(err => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
        });
        return;
    }

    if (req.url === '/api/os') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: platform.getOsName() }));
        return;
    }

    if (req.url === '/api/list') {
        platform.listServices().then(data => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        }).catch(err => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
        });
        return;
    }

    if (req.url === '/api/kill' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            try {
                const { pid } = JSON.parse(body);
                if (!pid || isNaN(pid)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: 'PID inválido' }));
                    return;
                }
                platform.killPid(Number(pid)).then(r => {
                    logAction(req, 'kill', 'pid=' + pid, r.success);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(r));
                });
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
            }
        });
        return;
    }

    if (req.url === '/api/restart-port' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            try {
                const { pid, port } = JSON.parse(body);
                if (!pid || isNaN(pid)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: 'PID inválido' }));
                    return;
                }
                restartProcess(Number(pid), port).then(r => {
                    logAction(req, 'restart-port', 'pid=' + pid + (port ? ' porta=' + port : ''), r.success);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(r));
                }).catch(err => {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: 'Erro ao reiniciar: ' + err.message }));
                });
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
            }
        });
        return;
    }

    if (req.url === '/api/control' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            try {
                const { action, service, scope } = JSON.parse(body);
                if (!['start', 'stop', 'restart'].includes(action)) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: 'Ação inválida' }));
                    return;
                }
                if (typeof service !== 'string' || !service || service.length > 200 || /[\0\r\n]/.test(service)) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: 'Serviço inválido' }));
                    return;
                }
                platform.controlService(action, service, scope === 'user' ? 'user' : 'system').then(r => {
                    logAction(req, 'control', action + ' ' + service + ' (' + (scope === 'user' ? 'user' : 'system') + ')', r.success);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(r));
                }).catch(err => {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: err.message }));
                });
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
            }
        });
        return;
    }

    if (req.url === '/api/docker' && req.method === 'GET') {
        execFile('docker', ['ps', '-a', '--format', '{{json .}}'], { timeout: 10000 }, (err, stdout) => {
            if (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ containers: [], available: false, error: err.message }));
                return;
            }
            const containers = stdout.split('\n').filter(Boolean).map(line => {
                try { return JSON.parse(line); } catch (e) { return null; }
            }).filter(Boolean);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ containers: containers, available: true }));
        });
        return;
    }

    if (req.url === '/api/docker-control' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            let parsed;
            try { parsed = JSON.parse(body); } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
                return;
            }
            const action = parsed.action;
            const container = parsed.container;
            if (!['start', 'stop', 'restart'].includes(action)) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Ação inválida (use start, stop ou restart)' }));
                return;
            }
            if (!container || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(String(container))) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Container inválido' }));
                return;
            }
            execFile('docker', [action, String(container)], { timeout: 60000 }, (err, stdout, stderr) => {
                logAction(req, 'docker-control', action + ' ' + container, !err);
                const detail = (stderr || stdout || '').trim();
                if (err) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: detail || err.message }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, message: 'Container ' + container + ': ação ' + action + ' concluída' }));
            });
        });
        return;
    }

    if (req.url === '/api/apps' && req.method === 'GET') {
        apps.appsPayload().then(payload => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(payload));
        }).catch(e => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ dir: null, apps: [], error: e.message }));
        });
        return;
    }

    if (req.url === '/api/apps-control' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            let parsed;
            try { parsed = JSON.parse(body); } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
                return;
            }
            const { id, action } = parsed;
            if (typeof id !== 'string' || !id || id.length > 300 || id.includes('\0')) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Aplicativo inválido' }));
                return;
            }
            if (!['start', 'stop', 'restart'].includes(action)) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Ação inválida (use start, stop ou restart)' }));
                return;
            }
            apps.controlApp(id, action).then(r => {
                logAction(req, 'apps-control', action + ' ' + id, r.success);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(r));
            }).catch(e => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: e.message }));
            });
        });
        return;
    }

    if (req.url === '/api/optimize/scan' && req.method === 'GET') {
        smart.scanAll().then(payload => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(payload));
        }).catch(e => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        });
        return;
    }

    if (req.url === '/api/optimize/run' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            let parsed;
            try { parsed = JSON.parse(body); } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
                return;
            }
            const actions = parsed.actions;
            if (!Array.isArray(actions) || actions.length === 0 || actions.length > 200 ||
                !actions.every(a => a && typeof a.type === 'string')) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Ações inválidas' }));
                return;
            }
            smart.runCleanup(actions).then(r => {
                logAction(req, 'optimize/run', actions.map(a => a.type).join(',') + ' freed=' + r.totalFreed, (r.results || []).every(x => x.ok));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, ...r }));
            }).catch(e => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: e.message }));
            });
        });
        return;
    }

    if (req.url.startsWith('/api/insights') && req.method === 'GET') {
        let force = false;
        try { force = new URL(req.url, 'http://localhost').searchParams.get('force') === '1'; } catch (e) { /* ignore */ }
        smart.insights(force).then(payload => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(payload));
        }).catch(e => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        });
        return;
    }

    if (req.url === '/api/servers' && req.method === 'GET') {
        const remotes = loadServersConfig().map(x => ({ id: x.id, name: x.name, url: x.url, local: false }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ servers: [{ id: 'local', name: 'Este PC', url: '', local: true }, ...remotes] }));
        return;
    }

    if (String(req.url || '').startsWith('/api/servers/') && req.method === 'GET') {
        let sid = '';
        try { sid = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice('/api/servers/'.length).split('/')[0]); } catch (e) { /* ignore */ }
        proxyServerSystem(sid).then(r => {
            res.writeHead(r.status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(r.body));
        });
        return;
    }

    if (req.url === '/api/terminal/run' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            if (!TERMINAL_ENABLED) {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Terminal web desligado. Para habilitar: CONTROLAPPS_TERMINAL=1 no servidor (e CONTROLAPPS_TOKEN definido).' }));
                return;
            }
            if (!TOKEN) {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Terminal exige autenticação: defina CONTROLAPPS_TOKEN no servidor.' }));
                return;
            }
            let parsed;
            try { parsed = JSON.parse(body); } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'JSON inválido' }));
                return;
            }
            const command = String(parsed.command || '');
            if (!command.trim() || command.length > 2000) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: 'Comando inválido' }));
                return;
            }
            runTerminalCommand(command).then(r => {
                logAction(req, 'terminal', command.slice(0, 80), r.success);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(r));
            });
        });
        return;
    }

    if (req.url === '/api/export.csv' && req.method === 'GET') {
        buildReportCsv().then(csv => {
            const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="controlapps-relatorio-' + stamp + '.csv"' });
            res.end(csv);
        }).catch(err => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
        });
        return;
    }

    let urlPath;
    try {
        urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch (e) {
        res.writeHead(400);
        res.end('URL inválida');
        return;
    }
    if (urlPath === '/') urlPath = '/index.html';
    const publicDir = path.join(__dirname, 'public');
    const filePath = path.resolve(publicDir, '.' + urlPath);
    if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
        res.writeHead(403);
        res.end('Acesso negado');
        return;
    }

    const ext = path.extname(filePath);
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404);
            res.end('Não encontrado');
            return;
        }
        const headers = { 'Content-Type': MIME[ext] || 'text/plain' };
        if (ext === '.html') headers['Cache-Control'] = 'no-cache';
        res.writeHead(200, headers);
        res.end(data);
    });
});

server.on('upgrade', (req, socket) => {
    let pathname = '', tokenQ = '';
    try {
        const u = new URL(req.url || '', 'http://localhost');
        pathname = u.pathname; tokenQ = u.searchParams.get('token') || '';
    } catch (e) { /* ignore */ }
    if (pathname !== '/ws') { socket.destroy(); return; }
    if (TOKEN && !tokenMatches(tokenQ) && !tokenMatches(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')) && !tokenMatches(req.headers['x-controlapps-token'] || '')) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const tick = () => { try { if (!socket.destroyed) socket.write(wsFrame(JSON.stringify({ type: 'tick', ts: Date.now() }))); } catch (e) { /* ignore */ } };
    tick();
    const timer = setInterval(tick, 5000);
    let buf = Buffer.alloc(0);
    const cleanup = () => { clearInterval(timer); try { socket.destroy(); } catch (e) { /* ignore */ } };
    socket.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
            const opcode = buf[0] & 0x0f;
            const masked = (buf[1] & 0x80) !== 0;
            let len = buf[1] & 0x7f;
            let off = 2;
            if (len === 126) { if (buf.length < off + 2) return; len = buf.readUInt16BE(off); off += 2; }
            else if (len === 127) { if (buf.length < off + 8) return; len = Number(buf.readBigUInt64BE(off)); off += 8; }
            if (masked) { if (buf.length < off + 4) return; off += 4; }
            if (buf.length < off + len) return;
            const payload = buf.subarray(off, off + len);
            buf = buf.subarray(off + len);
            if (opcode === 8) { cleanup(); return; }
            if (opcode === 9) { try { socket.write(wsFrame(payload, 10)); } catch (e) { /* ignore */ } }
        }
    });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
});

server.listen(PORT, HOST, () => {
    console.log(`ControlApps rodando em http://${HOST}:${PORT}`);
    if (HOST === '0.0.0.0') console.log('Aviso: escutando em todas as interfaces (rede local), sem autenticação.');
});
