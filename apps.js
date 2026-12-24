'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const platform = require('./platform');

const ROOT = __dirname;
const RUN_DIR = path.join(ROOT, '.run');
const LOG_DIR = path.join(RUN_DIR, 'logs');
const CONFIG_FILE = path.join(ROOT, 'apps.json');
const DEFAULT_PROJECTS_DIR = process.env.CONTROLAPPS_PROJECTS_DIR || platform.projectsDir(ROOT);

const START_TIMEOUT_MS = 45000;
const STOP_TIMEOUT_MS = 30000;
const DOCKER_CACHE_MS = 3000;
const SELF_PID = process.pid;

const ENTRY_PY = ['main.py', 'app.py', 'run.py', 'server.py'];
const CANDIDATES = ['package.json', 'pubspec.yaml', 'pyproject.toml', 'requirements.txt', 'composer.json', 'Cargo.toml', 'go.mod', 'Dockerfile', 'manage.py', 'index.html'];
const TYPE_LABEL = { node: 'Node.js', python: 'Python', docker: 'Docker', script: 'Script', static: 'Estático', other: 'Outro' };

const RUNTIME_RE = /^\s*"?((?:[\w.+:\\/-]+[\\/])?(?:node|npm|npx|pnpm|yarn|python[0-9.]*|uvicorn|gunicorn|flask|docker|podman|wrangler|vite|esbuild|php|ruby|java|deno|bun))\b/;
const SHELL_RE = /^\s*"?((?:[\w.+:\\/-]+[\\/])?(?:bash|sh|zsh|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?))\b/;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function isFile(p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }

function loadConfig() {
    const base = readJson(CONFIG_FILE);
    const cfg = base && typeof base === 'object' ? base : {};
    // apps.local.json (pessoal, ignorado pelo git) tem precedência sobre o apps.json versionado.
    const local = readJson(path.join(ROOT, 'apps.local.json'));
    if (!local || typeof local !== 'object') return cfg;
    return {
        ...cfg,
        dir: local.dir !== undefined ? local.dir : cfg.dir,
        exclude: local.exclude !== undefined ? local.exclude : cfg.exclude,
        apps: { ...(cfg.apps || {}), ...(local.apps || {}) },
    };
}

function logFileFor(id) {
    return path.join(LOG_DIR, id.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.log');
}
function pidFileFor(id) {
    return path.join(RUN_DIR, id.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.pid');
}
function readPidFile(id) {
    try {
        const pid = parseInt(fs.readFileSync(pidFileFor(id), 'utf8').trim(), 10);
        return Number.isFinite(pid) && pid > 1 ? pid : null;
    } catch (e) { return null; }
}
function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function appendLog(file, line) {
    try { fs.appendFileSync(file, line); } catch (e) { /* ignore */ }
}
function logTail(file, lines) {
    try {
        const txt = fs.readFileSync(file, 'utf8');
        const arr = txt.split('\n').filter(Boolean);
        return arr.slice(-(lines || 8)).join('\n');
    } catch (e) { return ''; }
}
function clearPidFile(id) {
    try { fs.unlinkSync(pidFileFor(id)); } catch (e) { /* ignore */ }
}

// ------------------------------------------------------- arvore de processos
// Coleta da árvore/grupos (Linux) e taskkill /T (Windows) ficam no adapter.
function killTree(roots, sig) { return platform.killTree(roots, sig === 'SIGKILL'); }

// ------------------------------------------------------- dependencias

// Escopo do app: 'system' quando quem sobe/para é um serviço do sistema
// (systemd sem --user, sc/net/PowerShell no Windows); 'user' nos demais
// casos (projetos em ~/projects rodando como o usuário atual).
function appScope(app) {
    const start = String(app.start || '');
    const stop = String(app.stop || '');
    const cmds = start + ' ' + stop;
    if (/\bsc(?:\.exe)?\s+(start|stop)\b/i.test(cmds) || /\bnet\s+(start|stop)\b/i.test(cmds) || /(Start-Service|Stop-Service)/i.test(cmds)) return 'system';
    if (/\bsystemctl\b/.test(cmds)) return /systemctl\s+--user\b/.test(cmds) ? 'user' : 'system';
    return 'user';
}

function depsMissing(app) {
    // serviço do SO (systemd ou serviço Windows) gerencia o próprio ambiente
    if (app.start && (/\bsystemctl\b/.test(app.start) || /\bsc(?:\.exe)?\s+(start|stop)\b/i.test(app.start) || /\bnet\s+(start|stop)\b/i.test(app.start) || /(Start-Service|Stop-Service)/i.test(app.start))) return false;
    if (app.type === 'node') return !isDir(path.join(app.path, 'node_modules'));
    if (app.type === 'python') {
        const hasVenv = isDir(path.join(app.path, '.venv')) || isDir(path.join(app.path, 'venv'));
        return !hasVenv && isFile(path.join(app.path, 'requirements.txt'));
    }
    return false;
}

function runCmd(app, cmd, timeoutMs, logFile) {
    return new Promise(resolve => {
        appendLog(logFile, '\n=== ' + new Date().toISOString() + ' | ' + cmd + '\n');
        const spec = platform.shellSpec();
        execFile(spec.file, [...spec.prefix, cmd], {
            cwd: app.path, timeout: timeoutMs, env: process.env, windowsHide: true,
            maxBuffer: 16 * 1024 * 1024,
        }, (err, stdout, stderr) => {
            if (stdout) appendLog(logFile, String(stdout));
            if (stderr) appendLog(logFile, String(stderr));
            const tail = logTail(logFile, 6);
            resolve({ ok: !err, error: err ? (err.message + (tail ? '\n' + tail : '')) : null });
        });
    });
}

// instala dependencias que faltam antes do primeiro start
async function ensureDeps(app, logFile) {
    if (!depsMissing(app)) return { ok: true, installed: false };

    if (app.type === 'node') {
        const pm = isFile(path.join(app.path, 'pnpm-lock.yaml')) && !isFile(path.join(app.path, 'package-lock.json')) ? 'pnpm' : 'npm';
        const cmd = pm === 'pnpm' ? 'pnpm install' : 'npm install --no-audit --no-fund';
        const r = await runCmd(app, cmd, 300000, logFile);
        return { ok: r.ok, installed: r.ok, error: r.error };
    }

    if (app.type === 'python') {
        if (!isFile(path.join(app.path, 'requirements.txt'))) return { ok: true, installed: false };
        const r = await runCmd(app, platform.pythonCmd() + ' -m venv venv && ' + platform.venvPipCmd(), 300000, logFile);
        if (r.ok) app.start = String(app.start || '').replace(/^"?python[0-9.]*"?\s+/i, '"' + platform.venvPythonRel() + '" ');
        return { ok: r.ok, installed: r.ok, error: r.error };
    }

    return { ok: true, installed: false };
}

// ---------------------------------------------------------------- deteccao

function detectApp(dir, id) {
    const pkg = readJson(path.join(dir, 'package.json'));
    const compose = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'compose.yml'].map(f => path.join(dir, f)).find(isFile);
    const hasIndex = isFile(path.join(dir, 'index.html'));
    let d = null;

    if (platform.isWindows && isFile(path.join(dir, 'iniciar.bat')) && isFile(path.join(dir, 'parar.bat'))) {
        d = { type: 'script', start: 'iniciar.bat', stop: 'parar.bat' };
    } else if (platform.isWindows && isFile(path.join(dir, 'app.bat'))) {
        d = { type: 'script', start: 'app.bat start', stop: 'app.bat stop' };
    } else if (platform.isWindows && isFile(path.join(dir, 'start.bat'))) {
        d = { type: 'script', start: 'start.bat', stop: 'start.bat stop' };
    } else if (platform.isWindows && isFile(path.join(dir, 'run.bat'))) {
        d = { type: 'script', start: 'run.bat', stop: null };
    } else if (isFile(path.join(dir, 'iniciar.sh')) && isFile(path.join(dir, 'parar.sh'))) {
        d = { type: 'script', start: './iniciar.sh', stop: './parar.sh' };
    } else if (isFile(path.join(dir, 'app.sh'))) {
        d = { type: 'script', start: './app.sh start', stop: './app.sh stop' };
    } else if (isFile(path.join(dir, 'start.sh'))) {
        d = { type: 'script', start: './start.sh', stop: './start.sh stop' };
    } else if (isFile(path.join(dir, 'run.sh'))) {
        d = { type: 'script', start: './run.sh', stop: null };
    } else if (pkg && pkg.scripts && (pkg.scripts.start || pkg.scripts.dev)) {
        const pm = isFile(path.join(dir, 'pnpm-lock.yaml')) && !isFile(path.join(dir, 'package-lock.json')) ? 'pnpm' : 'npm';
        const which = pkg.scripts.start ? 'start' : 'dev';
        d = { type: 'node', start: pm + ' run ' + which, stop: null };
    } else if (compose) {
        d = { type: 'docker', start: 'docker compose up -d', stop: 'docker compose down' };
    } else if (hasIndex) {
        d = { type: 'static', start: null, stop: null };
    } else {
        const entry = ENTRY_PY.find(f => isFile(path.join(dir, f)));
        const single = entry || (() => {
            try {
                const pys = fs.readdirSync(dir).filter(f => f.endsWith('.py') && !f.startsWith('.'));
                return pys.length === 1 ? pys[0] : null;
            } catch (e) { return null; }
        })();
        if (single) {
            let py = platform.pythonCmd();
            const cands = platform.isWindows
                ? ['.venv\\Scripts\\python.exe', 'venv\\Scripts\\python.exe']
                : ['.venv/bin/python', 'venv/bin/python'];
            for (const c of cands) { if (isFile(path.join(dir, ...c.split(platform.isWindows ? '\\' : '/')))) { py = '"' + c + '"'; break; } }
            d = { type: 'python', start: py + ' ' + single, stop: null };
        }
    }

    if (!d) {
        if (!CANDIDATES.some(f => isFile(path.join(dir, f)))) return null;
        d = { type: 'other', start: null, stop: null };
    }

    const name = path.basename(dir);
    // unidades systemd versionadas no diretório (ex.: minha-unidade.service):
    // processos delas são atribuídos ao app pelo cgroup
    let units = [];
    try { units = fs.readdirSync(dir).filter(f => f.endsWith('.service')); } catch (e) { /* ignore */ }
    return Object.assign({ id, name, label: name, path: dir, url: null, port: null, host: null, detail: TYPE_LABEL[d.type] || d.type }, d, units.length ? { units } : {});
}

function applyConfig(app, cfgApp) {
    if (!cfgApp) return app;
    ['label', 'url', 'port', 'host', 'start', 'stop', 'type', 'detail'].forEach(k => {
        if (cfgApp[k] !== undefined) app[k] = cfgApp[k];
    });
    if (cfgApp.unit) app.units = [String(cfgApp.unit)];
    if (Array.isArray(cfgApp.units)) app.units = cfgApp.units.map(String);
    if (app.type === 'static' && app.port && !app.start) {
        app.start = platform.pythonCmd() + ' -m http.server ' + app.port + ' --bind 127.0.0.1';
    }
    if (!app.url && app.port) app.url = 'http://' + (app.host || '127.0.0.1') + ':' + app.port;
    return app;
}

function expandDir(d) {
    if (!d) return DEFAULT_PROJECTS_DIR;
    if (d === '~') return os.homedir();
    if (d.startsWith('~/') || d.startsWith('~\\')) return path.join(os.homedir(), d.slice(2));
    return d;
}

function listApps() {
    const cfg = loadConfig();
    const base = expandDir(cfg.dir);
    const exclude = new Set(cfg.exclude || []);
    const overrides = cfg.apps || {};
    const apps = [];

    if (!isDir(base)) return { dir: base, apps: [], error: 'Diretório de projetos não encontrado: ' + base };

    let entries = [];
    try {
        entries = fs.readdirSync(base, { withFileTypes: true })
            .filter(e => e.isDirectory() && !e.name.startsWith('.') && !exclude.has(e.name))
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
        return { dir: base, apps: [], error: 'Não foi possível ler ' + base + ': ' + e.message };
    }

    for (const e of entries) {
        const dir = path.join(base, e.name);
        const app = detectApp(dir, e.name);
        const ov = overrides[e.name];
        if (ov && ov.enabled === false) continue;

        // "fraco" = sem comando proprio no nivel 1 (estatico/outro/nenhum):
        // vale procurar subprojetos iniciaveis (ex.: projeto-pai/subprojeto)
        const weak = !app || app.type === 'static' || app.type === 'other';

        if (app && !weak) { apps.push(applyConfig(app, ov)); continue; }

        let children = [];
        try { children = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { continue; }
        const childApps = [];
        for (const c of children) {
            if (!c.isDirectory() || c.name.startsWith('.') || c.name === 'node_modules') continue;
            const cid = e.name + '/' + c.name;
            const cov = overrides[cid];
            if (cov && cov.enabled === false) continue;
            const child = detectApp(path.join(dir, c.name), cid);
            if (!child) continue;
            const withCfg = applyConfig(child, cov);
            if (withCfg.start) childApps.push(withCfg);
        }

        if (app) {
            apps.push(applyConfig(app, ov));
            apps.push(...childApps);
        } else if (childApps.length) {
            apps.push(...childApps);
        } else {
            // parece um projeto, mas nenhum subpasta tem comando: lista como "outro"
            const looksProject = children.some(c => c.isDirectory() && !c.name.startsWith('.') && c.name !== 'node_modules');
            if (looksProject) {
                apps.push(applyConfig({
                    id: e.name, name: e.name, label: e.name, path: dir,
                    url: null, port: null, host: null, type: 'other', start: null, stop: null,
                    detail: TYPE_LABEL.other
                }, ov));
            }
        }
    }

    return { dir: base, apps };
}

// ------------------------------------------------------------------- status

// Portas/processos escutados vêm do adapter (Linux: /proc; Windows: netstat/CIM).

function matchProcs(app, procs) {
    const base = app.path;
    const norm = v => platform.isWindows ? String(v || '').toLowerCase() : String(v || '');
    const baseN = norm(base);
    return procs.filter(pr => {
        if (pr.pid === SELF_PID) return false;
        if (app.units && app.units.length && pr.unit && app.units.includes(pr.unit)) return true;
        // unidades systemd (Linux): o cgroup do processo casa com a unidade do app.
        // No Windows não há cgroup: o casamento é por cwd (Linux), cmdline ou exe dentro da pasta.
        if (app.units && app.units.length && !pr.unit && platform.isWindows && pr.exe) {
            // sem unidade detectável no Windows — cai para as checagens abaixo
        }
        const inCwd = !!pr.cwd && (norm(pr.cwd) === baseN || norm(pr.cwd).startsWith(baseN + path.sep));
        const inCmd = norm(pr.cmd).includes(baseN);
        const inExe = !!pr.exe && (norm(pr.exe) === baseN || norm(pr.exe).startsWith(baseN + path.sep));
        if (!inCwd && !inCmd && !inExe) return false;
        if (RUNTIME_RE.test(pr.cmd)) return true;
        if (SHELL_RE.test(pr.cmd) && (inCmd || inExe)) return true;
        return false;
    });
}

function portListening(app, ports) {
    if (!app.port) return false;
    const want = Number(app.port);
    const host = app.host;
    return ports.some(l => {
        if (l.port !== want) return false;
        if (!host) return true;
        if (!l.host) return true;
        if (l.host === '0.0.0.0' || l.host === '::' || l.host === '::0') return true;
        return l.host === host;
    });
}

const dockerCache = new Map();
function dockerRunning(app) {
    const cached = dockerCache.get(app.path);
    if (cached && Date.now() - cached.t < DOCKER_CACHE_MS) return Promise.resolve(cached.v);
    return new Promise(resolve => {
        execFile('docker', ['compose', 'ps', '-q'], { cwd: app.path, timeout: 8000 }, (err, stdout) => {
            const v = !err && !!String(stdout || '').trim();
            dockerCache.set(app.path, { t: Date.now(), v });
            resolve(v);
        });
    });
}

// porta do host -> diretórios (working_dir) dos projetos compose que a publicam.
// O docker-proxy roda como root (fd ilegível p/ nós), então a posse da porta
// é atribuída pelo label do container, não pelo pid.
let dockerOwnersCache = { t: 0, map: null };
function dockerPortOwners() {
    if (dockerOwnersCache.map && Date.now() - dockerOwnersCache.t < DOCKER_CACHE_MS) {
        return Promise.resolve(dockerOwnersCache.map);
    }
    return new Promise(resolve => {
        execFile('docker', ['ps', '--format', '{{.Ports}}\t{{.Label "com.docker.compose.project.working_dir"}}'], { timeout: 8000 }, (err, stdout) => {
            const map = new Map();
            if (!err) {
                String(stdout || '').split('\n').forEach(line => {
                    const tab = line.indexOf('\t');
                    if (tab < 0) return;
                    const portsPart = line.slice(0, tab);
                    const dir = line.slice(tab + 1).trim();
                    if (!dir || !portsPart) return;
                    (portsPart.match(/:(\d+)->/g) || []).forEach(m => {
                        const port = parseInt(m.slice(1, -1), 10);
                        if (!map.has(port)) map.set(port, new Set());
                        map.get(port).add(dir);
                    });
                });
            }
            dockerOwnersCache = { t: Date.now(), map };
            resolve(map);
        });
    });
}

// dono (pid) de cada porta: Linux via inode (/proc/<pid>/fd), Windows via PID do netstat.
function buildOwners(ports, procs) { return platform.buildPortOwners(ports, procs); }

const DOCKER_PROC_RE = /docker-proxy|containerd-shim|dockerd|podman|com\.docker/;

async function makeCtx(apps) {
    const ports = await platform.listListeningPorts();
    const procs = await platform.listProcesses();
    const procByPid = new Map(procs.map(p => [p.pid, p]));
    const appOfPid = new Map();
    for (const a of apps) {
        for (const p of matchProcs(a, procs)) {
            if (!appOfPid.has(p.pid)) appOfPid.set(p.pid, a.id);
        }
    }
    const owners = buildOwners(ports, procs);
    const dockerPortOwnersMap = await dockerPortOwners();
    return { ports, procs, procByPid, appOfPid, owners, dockerPortOwners: dockerPortOwnersMap };
}

async function statusOf(app, ctx) {
    const procs = matchProcs(app, ctx.procs);
    if (procs.length) {
        return { running: true, via: 'processo', pid: procs[0].pid, pids: procs.map(p => p.pid) };
    }

    if (app.type === 'docker' && await dockerRunning(app)) {
        return { running: true, via: 'docker compose', pid: null, pids: [] };
    }

    if (portListening(app, ctx.ports)) {
        const portNum = Number(app.port);
        const owners = ctx.owners.get(portNum);
        const dirs = ctx.dockerPortOwners ? ctx.dockerPortOwners.get(portNum) : null;
        const publishedByMine = !!dirs && [...dirs].some(d => d === app.path);
        const publishedByOther = !!dirs && [...dirs].some(d => d !== app.path);

        if (publishedByMine) {
            return { running: true, via: 'docker (porta ' + app.port + ')', pid: null, pids: [] };
        }
        if (publishedByOther) {
            // porta publicada por container de outro projeto compose
        } else if (owners && owners.size) {
            let mine = false, other = false;
            for (const pid of owners) {
                const owner = ctx.appOfPid.get(pid);
                if (owner === app.id) mine = true;
                else if (owner) other = true;
                else {
                    const pr = ctx.procByPid.get(pid);
                    if (pr && DOCKER_PROC_RE.test(pr.cmd)) other = true;
                }
            }
            if (mine || !other) {
                const list = [...owners];
                return { running: true, via: 'porta ' + app.port, pid: list[0], pids: list };
            }
            // a porta pertence a outro aplicativo — segue para as demais checagens
        } else if (app.type === 'docker') {
            // app docker sem container próprio nessa porta: não sobe só pela porta
            // (ex.: daemon parado ou porta ocupada por outro processo, como um agente de outro projeto)
        } else {
            return { running: true, via: 'porta ' + app.port, pid: null, pids: [] };
        }
    }

    const pf = readPidFile(app.id);
    if (pf && alive(pf)) {
        return { running: true, via: 'pidfile', pid: pf, pids: [pf] };
    }
    return { running: false, via: '', pid: null, pids: [] };
}

// ------------------------------------------------------------------ controle

function spawnDetached(app, cmd, logFile) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    let fd;
    try { fd = fs.openSync(logFile, 'a'); } catch (e) { fd = null; }
    appendLog(logFile, '\n=== ' + new Date().toISOString() + ' | ' + cmd + '\n');
    const spec = platform.shellSpec();
    const child = spawn(spec.file, [...spec.prefix, cmd], {
        cwd: app.path,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', fd === null ? 'ignore' : fd, fd === null ? 'ignore' : fd],
        env: process.env,
    });
    if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
    child.unref();
    try { fs.writeFileSync(pidFileFor(app.id), String(child.pid)); } catch (e) { /* ignore */ }
    return child;
}

async function waitUntil(app, all, wantRunning, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const st = await statusOf(app, await makeCtx(all));
        if (st.running === wantRunning) return st;
        await sleep(700);
    }
    return statusOf(app, await makeCtx(all));
}

async function startApp(app, all) {
    if (!app.start) {
        return { success: false, message: app.label + ': sem comando de inicialização. Defina "start" em apps.json.' };
    }
    const now = await statusOf(app, await makeCtx(all));
    if (now.running) return { success: true, message: app.label + ' já está rodando' + (app.url ? ' (' + app.url + ')' : '') };

    const logFile = logFileFor(app.id);
    const deps = await ensureDeps(app, logFile);
    if (!deps.ok) {
        return { success: false, message: app.label + ': falha ao instalar dependências.\n' + (deps.error || 'erro desconhecido') };
    }

    let child;
    try {
        child = spawnDetached(app, app.start, logFile);
    } catch (e) {
        return { success: false, message: 'Falha ao executar: ' + e.message };
    }

    let exit = null;
    child.on('exit', (code, sig) => { exit = { code, sig }; });
    child.on('error', (err) => { exit = { code: -1, sig: null, err }; });

    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
        await sleep(700);
        const st = await statusOf(app, await makeCtx(all));
        if (st.running) {
            const pre = deps.installed ? 'dependências instaladas; ' : '';
            return { success: true, message: pre + app.label + ' iniciado' + (app.url ? ' — ' + app.url : '') + (st.pid ? ' (pid ' + st.pid + ')' : '') };
        }
        if (exit && exit.code !== 0) {
            const tail = logTail(logFile, 8);
            return { success: false, message: app.label + ' falhou ao iniciar (exit ' + (exit.code ?? exit.sig) + ').' + (tail ? '\n' + tail : '') };
        }
    }

    if (!exit) {
        return { success: true, message: app.label + ': iniciando (processo em execução, ainda subindo)…' };
    }
    const tail = logTail(logFile, 8);
    return { success: false, message: app.label + ' não confirmou em ' + Math.round(START_TIMEOUT_MS / 1000) + 's.' + (tail ? '\n' + tail : '') };
}

async function genericStop(app, all) {
    for (let round = 0; round < 3; round++) {
        const st = await statusOf(app, await makeCtx(all));
        if (!st.running) { clearPidFile(app.id); return true; }
        const pids = new Set(st.pids || []);
        const pf = readPidFile(app.id);
        if (pf) pids.add(pf);
        if (!pids.size) return false;
        killTree([...pids], 'SIGTERM');
        await waitUntil(app, all, false, 5000);
    }
    const st = await statusOf(app, await makeCtx(all));
    if (st.running) {
        const roots = new Set(st.pids || []);
        const pf = readPidFile(app.id);
        if (pf) roots.add(pf);
        killTree([...roots], 'SIGKILL');
    }
    await waitUntil(app, all, false, 3000);
    const final = await statusOf(app, await makeCtx(all));
    if (!final.running) clearPidFile(app.id);
    return !final.running;
}

async function stopApp(app, all) {
    const now = await statusOf(app, await makeCtx(all));
    if (!now.running) { clearPidFile(app.id); return { success: true, message: app.label + ' já estava parado' }; }

    if (app.stop) {
        const logFile = logFileFor(app.id);
        let child;
        try { child = spawnDetached(app, app.stop, logFile); }
        catch (e) { return { success: false, message: 'Falha ao executar: ' + e.message }; }

        let exit = null;
        child.on('exit', (code, sig) => { exit = { code, sig }; });
        child.on('error', () => { exit = { code: -1, sig: null }; });

        const st = await waitUntil(app, all, false, STOP_TIMEOUT_MS);
        if (!st.running) { clearPidFile(app.id); return { success: true, message: app.label + ' parado (dependências encerradas)' }; }
        if (exit && exit.code !== 0) {
            const tail = logTail(logFile, 8);
            return { success: false, message: app.label + ': comando de parada falhou (exit ' + (exit.code ?? exit.sig) + ').' + (tail ? '\n' + tail : '') };
        }
        return { success: false, message: app.label + ' ainda responde após ' + Math.round(STOP_TIMEOUT_MS / 1000) + 's. Veja o log em .run/logs/.' };
    }

    const ok = await genericStop(app, all);
    return ok
        ? { success: true, message: app.label + ' parado (dependências encerradas)' }
        : { success: false, message: 'Não foi possível parar ' + app.label + ' (sem processo identificado ou sem permissão).' };
}

async function controlApp(id, action) {
    const { apps, error } = listApps();
    if (error) return { success: false, message: error };
    const app = apps.find(a => a.id === id);
    if (!app) return { success: false, message: 'Aplicativo não encontrado: ' + id };

    const all = apps;
    if (action === 'start') return startApp(app, all);
    if (action === 'stop') {
        if (app.id === path.basename(ROOT)) {
            return { success: false, message: 'O ControlApps é esta própria aplicação — ele não pode se parar por aqui. ' + platform.stopSelfHint() };
        }
        return stopApp(app, all);
    }
    if (action === 'restart') {
        if (app.id === path.basename(ROOT)) return { success: false, message: 'Não é possível reiniciar o ControlApps por aqui.' };
        const s = await stopApp(app, all);
        if (!s.success && !/já estava parado/.test(s.message)) return s;
        await sleep(800);
        return startApp(app, all);
    }
    return { success: false, message: 'Ação inválida: ' + action };
}

async function appsPayload() {
    const { dir, apps, error } = listApps();
    if (error) return { dir, apps: [], error };
    const ctx = await makeCtx(apps);
    const out = await Promise.all(apps.map(async app => {
        let st;
        try { st = await statusOf(app, ctx); } catch (e) { st = { running: false, via: '', pid: null }; }
        return {
            id: app.id,
            name: app.name,
            label: app.label,
            path: app.path,
            type: app.type,
            typeLabel: app.detail || TYPE_LABEL[app.type] || app.type,
            start: app.start,
            stop: app.stop,
            url: app.url,
            port: app.port,
            running: !!st.running,
            status: st.running ? (st.via || 'ativo') : (app.start ? 'parado' : 'sem comando'),
            pid: st.pid || null,
            units: app.units || [],
            depsMissing: depsMissing(app),
            scope: appScope(app),
        };
    }));
    return { dir, apps: out };
}

module.exports = { listApps, appsPayload, controlApp };
