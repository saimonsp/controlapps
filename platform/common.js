'use strict';

// Código portável (Linux + Windows): helpers de processo/arquivo e parsers
// puros das saídas de ferramentas do Windows. Parsers ficam aqui para poderem
// ser testados em qualquer SO (ver scripts/test-platform.js).

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
function isFile(p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }

function execP(cmd, args, timeoutMs) {
    return new Promise((resolve, reject) => {
        execFile(cmd, args || [], { timeout: timeoutMs || 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
            if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); }
            else resolve({ stdout: stdout || '', stderr: stderr || '' });
        });
    });
}

function humanToBytes(s) {
    const m = String(s || '').match(/([\d.]+)\s*([KMGT]B?|B)\b/i);
    if (!m) return 0;
    const u = m[2].toUpperCase().replace(/B$/, '') || 'B';
    const mult = { B: 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[u] || 1;
    return Math.round(parseFloat(m[1]) * mult);
}

// Bytes -> string curta estilo `df -h` ("1.0T", "512M") para os campos texto do Dashboard.
function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1e12) return (n / 1e12).toFixed(1) + 'T';
    if (n >= 1e9) return (n / 1e9).toFixed(1) + 'G';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(n);
}

// Uso de CPU (%) entre duas leituras de os.cpus() (soma de todos os núcleos).
// Aceita os dois formatos: {times:{...}} (os.cpus()) e o objeto de tempos puro
// (snapshotCpuTimes do adapter Windows, que guarda só user/nice/sys/irq/idle).
function cpuUsageFromTimes(prev, cur) {
    if (!prev || !cur) return 0;
    let idleD = 0, totalD = 0;
    for (let i = 0; i < Math.min(prev.length, cur.length); i++) {
        const p = prev[i] && prev[i].times ? prev[i].times : prev[i];
        const c = cur[i] && cur[i].times ? cur[i].times : cur[i];
        if (!p || !c) continue;
        const total = (c.user + c.nice + c.sys + c.irq + c.idle) - (p.user + p.nice + p.sys + p.irq + p.idle);
        const idle = c.idle - p.idle;
        if (total > 0) { totalD += total; idleD += idle; }
    }
    if (!totalD) return 0;
    return Math.max(0, Math.min(100, (1 - idleD / totalD) * 100));
}

// Saída do `netstat -ano` (somente linhas TCP LISTENING) -> [{port,name,pid,addr}]
// Suporta Windows em qualquer idioma (LISTENING, ESCUTANDO, À L'ÉCOUTE, ABHÖREN…)
// usando o endereço remoto :0 como sinal independente de locale, além do nome do estado.
const NON_LISTENING_STATES = new Set([
    'ESTABLISHED', 'TIME_WAIT', 'CLOSE_WAIT', 'FIN_WAIT_1', 'FIN_WAIT_2',
    'SYN_SENT', 'SYN_RECEIVED', 'LAST_ACK', 'CLOSING', 'BOUND',
]);
function parseNetstatAno(stdout) {
    const out = [];
    const seen = new Set();
    String(stdout || '').split(/\r?\n/).forEach(line => {
        const f = line.trim().split(/\s+/);
        if (f.length < 5 || f[0].toUpperCase() !== 'TCP') return;
        const addr = f[1];
        const foreign = f[2];
        const pidStr = f[f.length - 1];
        const state = f.slice(3, -1).join(' ').toUpperCase();
        const isListening = state === 'LISTENING' ||
            ((foreign === '0.0.0.0:0' || foreign === '[::]:0' || foreign === '*:*') && state && !NON_LISTENING_STATES.has(state));
        if (!isListening) return;
        const colon = addr.lastIndexOf(':');
        if (colon < 0) return;
        const port = addr.slice(colon + 1);
        const pid = Number(pidStr);
        if (!/^\d+$/.test(port) || !Number.isInteger(pid)) return;
        const key = port + '|' + addr + '|' + pid;
        if (seen.has(key)) return;
        seen.add(key);
        let host = addr.slice(0, colon);
        if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
        out.push({ port, name: 'unknown', pid: String(pid), addr: host + ':' + port });
    });
    return out;
}

// Formata velocidade de link de rede no Windows: aceita tanto número em bps
// (propriedade Speed do Get-NetAdapter) quanto string já formatada ("1 Gbps" do LinkSpeed).
function fmtNetSpeed(v) {
    if (v == null || v === '') return 'N/A';
    if (typeof v === 'string') {
        const trimmed = v.trim();
        if (/^\d+(?:[.,]\d+)?\s*[KMGT]?bps$/i.test(trimmed)) return trimmed;
    }
    const n = Number(v) || 0;
    if (!n || !Number.isFinite(n)) return 'N/A';
    if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, '') + ' Gbps';
    if (n >= 1e6) return Math.round(n / 1e6) + ' Mbps';
    return Math.round(n / 1e3) + ' Kbps';
}

// Normaliza data serializada pelo PowerShell 5.1 ("/Date(1609459200000)/") ou ISO -> "YYYY-MM-DD".
function parsePsDate(v) {
    if (!v) return 'N/A';
    const s = String(v).trim();
    const m = /^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/.exec(s);
    if (m) {
        const d = new Date(Number(m[1]));
        if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
        return 'N/A';
    }
    const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
    if (iso) return iso[1];
    const d = new Date(s);
    return !isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : 'N/A';
}

// Saída CSV do `tasklist /FO CSV` -> Map pid(string) -> nome do processo.
function parseTasklistCsv(stdout) {
    const map = new Map();
    String(stdout || '').split(/\r?\n/).forEach(line => {
        const m = line.match(/^"([^"]+)","(\d+)",/);
        if (m) map.set(m[2], m[1]);
    });
    return map;
}

// Saída JSON (array) de um script PowerShell -> array (tolera objeto único/string vazia).
function parsePsJson(stdout) {
    const txt = String(stdout || '').trim();
    if (!txt) return [];
    try {
        const v = JSON.parse(txt);
        if (Array.isArray(v)) return v;
        return v ? [v] : [];
    } catch (e) { return []; }
}

// Comparação de caminhos respeitando a convenção do SO (Windows: sem diferenciar caixa).
function samePath(a, b) {
    if (process.platform === 'win32') return String(a).toLowerCase() === String(b).toLowerCase();
    return a === b;
}

function isUnder(candidate, root) {
    const c = process.platform === 'win32' ? String(candidate).toLowerCase() : candidate;
    const r = process.platform === 'win32' ? String(root).toLowerCase() : root;
    return c === r || c.startsWith(r + path.sep);
}

// Assinatura de portas conhecidas: último recurso de identificação quando o
// PID não é visível sem privilégio (ex.: ss sem -p para processo root).
// O frontend sinaliza "identificado pela porta" nesses casos.
const PORT_SIGNATURES = {
    '22': 'sshd', '53': 'DNS (systemd-resolved)', '111': 'rpcbind', '139': 'smbd (NetBIOS)',
    '445': 'smbd/Samba', '631': 'CUPS', '2049': 'NFS', '3306': 'MySQL/MariaDB',
    '33060': 'MySQL X', '5432': 'PostgreSQL', '6379': 'Redis', '11211': 'memcached',
    '9200': 'Elasticsearch', '9300': 'Elasticsearch', '27017': 'MongoDB', '32400': 'Plex',
    '5353': 'mDNS/Avahi', '5355': 'LLMNR', '6667': 'IRC', '179': 'BGP (FRR/bird)',
    '514': 'syslog (rsyslog)', '6969': 'Aria2 RPC', '51413': 'Transmission',
    '8009': 'Tomcat AJP', '8443': 'HTTPS (servidor web)', '9000': 'sonarqube/PHP-FPM',
    '9090': 'Prometheus', '9100': 'node_exporter', '3000': 'servidor web (porta 3000)',
    '5000': 'servidor web (porta 5000)', '5173': 'Vite (dev)', '8080': 'servidor web (porta 8080)',
};

const SERVER_HINT_RE = /docker-proxy|containerd|podman|nginx|apache|httpd|caddy|traefik|node|python|uvicorn|gunicorn|java|postgres|mysqld|redis|mongod|php|ruby|tomcat|varnish|haproxy/i;

// Procura, na linha de comando de todos os processos legíveis, quem declarou
// a porta (ex.: `uvicorn --port 8080`, `docker-proxy -host-port 8080`,
// `python -m http.server 8899`). Pura/testável: procs = [{pid,comm,cmd}].
function findProcessByPortToken(procs, port, excludePid) {
    const p = String(port);
    let best = null;
    for (const pr of (procs || [])) {
        if (!pr || pr.pid === excludePid || !Number.isInteger(pr.pid)) continue;
        const cmd = String(pr.cmd || '');
        if (!cmd) continue;
        let score = 0;
        if (new RegExp('(?:--port|--listen|port)[=:]\\s*' + p + '(?!\\d)').test(cmd)) score += 30;
        else if (new RegExp('(^|\\s)-p\\s+' + p + '(?!\\d)').test(cmd)) score += 25;
        else if (new RegExp('(^|[\\s:])' + p + '(?!\\d)').test(cmd)) score += 12;
        if (!score) continue;
        if (SERVER_HINT_RE.test(pr.comm || '') || SERVER_HINT_RE.test(cmd)) score += 20;
        if (/\b(docker-proxy|containerd-shim)\b/.test(cmd)) score += 15;
        if (!best || score > best.score) best = { pid: pr.pid, comm: pr.comm || '', cmd, score };
    }
    return best;
}

// Nome curto do processo a partir da linha de comando ("C:\...\node.exe" -> "node.exe").
function nameFromCmdline(cmd) {
    const s = String(cmd || '').trim();
    let first = '';
    if (s.startsWith('"')) {
        const m = s.match(/^"([^"]+)"/);
        first = m ? m[1] : s.slice(1);
    } else {
        first = s.split(/\s+/)[0] || '';
    }
    return first.split(/[\\/]/).pop() || '';
}

module.exports = {
    isDir, isFile, execP, humanToBytes, fmtSize, fmtNetSpeed, parsePsDate,
    cpuUsageFromTimes, parseNetstatAno, parseTasklistCsv, parsePsJson,
    samePath, isUnder, PORT_SIGNATURES, findProcessByPortToken, nameFromCmdline,
};
