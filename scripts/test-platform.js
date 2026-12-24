'use strict';

// Smoke multiplataforma (sem dependências): valida os parsers puros do
// Windows/Linux em qualquer SO e sobe o servidor para checar os endpoints
// básicos. Uso: npm test

const assert = require('assert');
const { spawn } = require('child_process');
const http = require('http');

const net = require('net');
const crypto = require('crypto');
const common = require('../platform/common');
const smart = require('../smart');
const platform = require('../platform');

function get(port, path, headers) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path, timeout: 20000, headers: headers || {} }, res => {
            let body = '';
            res.on('data', c => body += c);
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
}

function postJson(port, path, obj, headers) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify(obj);
        const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', timeout: 20000,
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...(headers || {}) } }, res => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => resolve({ status: res.statusCode, body: data }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

async function main() {
    // --- parsers puros (amostras reais de saída do Windows) ---
    const netstat = [
        '  TCP    127.0.0.1:5555         0.0.0.0:0              LISTENING       6170',
        '  TCP    [::]:8080              [::]:0                 LISTENING       4242',
        '  TCP    127.0.0.1:5555         127.0.0.1:50000        ESTABLISHED     6170',
        '  UDP    0.0.0.0:500            *:*                                    1234',
    ].join('\r\n');
    const ports = common.parseNetstatAno(netstat);
    assert.strictEqual(ports.length, 2, 'netstat: só LISTENING');
    assert.deepStrictEqual(ports[0], { port: '5555', name: 'unknown', pid: '6170', addr: '127.0.0.1:5555' });
    assert.strictEqual(ports[1].addr, ':::8080');

    const tasklist = '"node.exe","6170","Console","1","45.000 K"\r\n"svchost.exe","1024","Services","0","12.000 K"';
    const names = common.parseTasklistCsv(tasklist);
    assert.strictEqual(names.get('6170'), 'node.exe');
    assert.strictEqual(names.get('1024'), 'svchost.exe');

    const usage = common.cpuUsageFromTimes(
        [{ times: { user: 100, nice: 0, sys: 100, irq: 0, idle: 800 } }],
        [{ times: { user: 200, nice: 0, sys: 200, irq: 0, idle: 1000 } }],
    );
    assert.strictEqual(Math.round(usage), 50, 'cpuUsageFromTimes 50%');
    // Formato do snapshot do adapter Windows (objeto de tempos puro, sem .times)
    const usagePlain = common.cpuUsageFromTimes(
        [{ user: 100, nice: 0, sys: 100, irq: 0, idle: 800 }],
        [{ user: 200, nice: 0, sys: 200, irq: 0, idle: 1000 }],
    );
    assert.strictEqual(Math.round(usagePlain), 50, 'cpuUsageFromTimes formato puro 50%');
    assert.strictEqual(common.cpuUsageFromTimes([], []), 0);
    assert.strictEqual(common.cpuUsageFromTimes(null, null), 0);

    assert.strictEqual(common.fmtSize(0), '0');
    assert.strictEqual(common.fmtSize(2e9), '2.0G');
    assert.strictEqual(common.humanToBytes('Archive size: 200M'), 200000000);

    // Identificação de processo pela porta declarada na linha de comando
    const procs = [
        { pid: 111, comm: 'uvicorn', cmd: 'uvicorn app:app --port 8080' },
        { pid: 222, comm: 'docker-proxy', cmd: 'docker-proxy -container-ip 172.17.0.2 -container-port 8080 -host-port 8080 -host-ip 127.0.0.1' },
        { pid: 333, comm: 'ss', cmd: 'ss -tlnp sport = :8080' },
        { pid: 444, comm: 'python3', cmd: 'python3 -m http.server 8899' },
    ];
    const byPort = common.findProcessByPortToken(procs, 8080, 999);
    assert.ok(byPort && (byPort.pid === 222 || byPort.pid === 111), 'findProcessByPortToken 8080: ' + JSON.stringify(byPort));
    assert.strictEqual(common.findProcessByPortToken(procs, 8899, 999).pid, 444);
    assert.strictEqual(common.findProcessByPortToken(procs, 12345, 999), null);
    assert.strictEqual(common.PORT_SIGNATURES['5432'], 'PostgreSQL');
    assert.strictEqual(common.nameFromCmdline('"C:\\Program Files\\nodejs\\node.exe" server.js'), 'node.exe');
    assert.strictEqual(common.nameFromCmdline('/usr/bin/python3 main.py'), 'python3');

    assert.ok(platform.id === 'windows' || platform.id === 'linux', 'platform id');
    assert.ok(Array.isArray(platform.tmpRoots()) && platform.tmpRoots().length > 0, 'tmpRoots');
    assert.ok(typeof platform.getOsName() === 'string' && platform.getOsName().length > 0, 'getOsName');
    // Alertas sustentados: janela fabricada de 30 min em 90% -> um único alerta crit (both)
    const nowF = Date.now();
    const fakeSamples = Array.from({ length: 30 }, (_, i) => ({ t: nowF - (29 - i) * 60000, cpu: 90, mem: 88 }));
    const al = smart.sustainedAlerts(fakeSamples, nowF);
    assert.strictEqual(al.length, 1, 'alerta sustentado combinado único');
    assert.strictEqual(al[0].kind, 'both');
    assert.deepStrictEqual(smart.sustainedAlerts(fakeSamples.slice(-3), nowF), [], 'janela curta não alerta');

    // Hardening do smart.js: file/dup só apaga arquivos (recusa diretório), cachePath exige whitelist e bloqueia dotfiles sensíveis
    {
        const fs0 = require('fs');
        const os0 = require('os');
        const path0 = require('path');
        const tmpDir = fs0.mkdtempSync(path0.join(os0.tmpdir(), 'controlapps-test-'));
        const tmpFile = path0.join(tmpDir, 'sample.txt');
        fs0.writeFileSync(tmpFile, 'ok');
        try {
            const dirRes = await smart.runCleanup([{ type: 'file', target: tmpDir }]);
            assert.strictEqual(dirRes.results[0].ok, false, 'type:file não deve apagar diretório');
            assert.ok(fs0.existsSync(tmpDir), 'diretório deve continuar existindo');

            const cacheRes = await smart.runCleanup([{ type: 'cachePath', target: tmpDir }]);
            assert.strictEqual(cacheRes.results[0].ok, false, 'cachePath deve recusar pasta fora de knownCacheDirs');

            const fileRes = await smart.runCleanup([{ type: 'file', target: tmpFile }]);
            assert.strictEqual(fileRes.results[0].ok, true, 'type:file deve apagar arquivo permitido');
            assert.strictEqual(fileRes.results[0].freed, 2);
            assert.strictEqual(fs0.existsSync(tmpFile), false);

            assert.throws(() => smart.validateDeletable(path0.join(os0.homedir(), '.ssh', 'id_rsa')), /sensível/, 'deve recusar ~/.ssh');
        } finally {
            fs0.rmSync(tmpDir, { recursive: true, force: true });
        }
    }

    const launch = await platform.getProcessLaunchInfo(process.pid);
    assert.ok(launch && ((launch.argv && launch.argv.length > 0) || (launch.commandLine && launch.commandLine.length > 0)), 'getProcessLaunchInfo do próprio processo');

    // --- boot do servidor ---
    const port = 5556;
    let serverLog = '';
    const child = spawn(process.execPath, ['server.js'], {
        cwd: require('path').join(__dirname, '..'),
        env: { ...process.env, CONTROLAPPS_PORT: String(port), CONTROLAPPS_HOST: '127.0.0.1' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', c => { serverLog += c; });
    child.stderr.on('data', c => { serverLog += c; });
    try {
        let up = false;
        for (let i = 0; i < 40 && !up; i++) {
            try { const r = await get(port, '/api/os'); up = r.status === 200; if (up) assert.ok(JSON.parse(r.body).name, 'os name'); }
            catch (e) { await new Promise(r => setTimeout(r, 250)); }
        }
        assert.ok(up, 'servidor não respondeu em /api/os');
        const sys = await get(port, '/api/system');
        assert.strictEqual(sys.status, 200, '/api/system -> ' + sys.body.slice(0, 400) + ' | log: ' + serverLog.slice(-600));
        const parsed = JSON.parse(sys.body);
        assert.ok(parsed.cpu && parsed.memory && parsed.disk, '/api/system shape');
        const lst = await get(port, '/api/list');
        assert.strictEqual(lst.status, 200, '/api/list -> ' + lst.body.slice(0, 200));
        const plst = JSON.parse(lst.body);
        assert.ok(Array.isArray(plst.zombies), '/api/list.zombies deve ser array');
        assert.ok(plst.listening.every(p => !p.name || p.name !== 'unknown' || p.scope), '/api/list identificação');
        const ins = await get(port, '/api/insights?force=1');
        assert.strictEqual(ins.status, 200, '/api/insights -> ' + ins.body.slice(0, 400) + ' | log: ' + serverLog.slice(-600));
        const pins = JSON.parse(ins.body);
        assert.ok(typeof pins.score === 'number' && Array.isArray(pins.insights), '/api/insights shape');
        for (const it of pins.insights) {
            if (it.tab) assert.ok(it.filter && typeof it.filter.kind === 'string', 'insight com tab deve trazer filter: ' + it.title);
        }
        const csv = await get(port, '/api/export.csv');
        assert.strictEqual(csv.status, 200, '/api/export.csv -> ' + csv.body.slice(0, 200));
        for (const needle of ['hostname', 'cpu', 'memoria', 'porta', 'servico', 'insights']) {
            assert.ok(csv.body.includes(needle), 'CSV deve conter a seção: ' + needle);
        }
        // Terminal desligado por padrão (instância principal sem CONTROLAPPS_TERMINAL)
        const termOff = await postJson(port, '/api/terminal/run', { command: 'echo oi' });
        assert.strictEqual(termOff.status, 403, 'terminal desligado -> 403: ' + termOff.body.slice(0, 120));
        const zmb = pins.insights.find(i => i.filter && i.filter.kind === 'zombie');
        if (zmb) assert.strictEqual(zmb.tab, 'services');
        // --- token opcional + rate limiting + log de ações (segunda instância) ---
        const tport = 5557;
        const tchild = spawn(process.execPath, ['server.js'], {
            cwd: require('path').join(__dirname, '..'),
            env: { ...process.env, CONTROLAPPS_PORT: String(tport), CONTROLAPPS_HOST: '127.0.0.1', CONTROLAPPS_TOKEN: 'token-de-teste' },
            stdio: 'ignore',
        });
        try {
            let up2 = false;
            for (let i = 0; i < 40 && !up2; i++) {
                try { const r = await get(tport, '/api/os'); up2 = r.status === 401; } catch (e) { await new Promise(r2 => setTimeout(r2, 250)); }
            }
            assert.ok(up2, 'servidor com token deve responder 401 sem credencial');
            assert.strictEqual((await get(tport, '/api/os', { Authorization: 'Bearer errado' })).status, 401, 'token errado -> 401');
            const auth = { Authorization: 'Bearer token-de-teste' };
            assert.strictEqual((await get(tport, '/api/os', auth)).status, 200, 'token certo -> 200');
            // 1 ação válida (formato) para gerar log + rajada até o limite de 30/min
            const one = await postJson(tport, '/api/control', { action: 'stop', service: '__teste_inexistente__', scope: 'user' }, auth);
            assert.strictEqual(one.status, 200, 'control autenticado responde 200');
            let lastStatus = 0;
            for (let i = 0; i < 31; i++) {
                lastStatus = (await postJson(tport, '/api/control', { action: 'bogus', service: 'x' }, auth)).status;
            }
            assert.strictEqual(lastStatus, 429, 'rate limit deve barrar após 30 ações/min (recebido ' + lastStatus + ')');
            // Multi-servidor: main (5556) faz proxy para a instância com token (5557)
            const fs0 = require('fs');
            const servPath = require('path').join(__dirname, '..', 'servers.local.json');
            const hadServ = fs0.existsSync(servPath);
            const prevServ = hadServ ? fs0.readFileSync(servPath, 'utf8') : null;
            try {
                fs0.writeFileSync(servPath, JSON.stringify({ servers: [{ name: 'Segundo Teste', url: 'http://127.0.0.1:' + tport, token: 'token-de-teste' }] }));
                const prox = await get(port, '/api/servers/segundo-teste/system');
                assert.strictEqual(prox.status, 200, 'proxy multi-servidor -> ' + prox.body.slice(0, 200));
                assert.strictEqual(JSON.parse(prox.body).serverName, 'Segundo Teste');
            } finally {
                if (hadServ) fs0.writeFileSync(servPath, prevServ); else { try { fs0.unlinkSync(servPath); } catch (e) { /* ignore */ } }
            }
            // WebSocket: handshake 101 + primeiro frame de tick
            const wsData = await new Promise((resolve, reject) => {
                const sock = net.connect(tport, '127.0.0.1', () => {
                    const key = crypto.randomBytes(16).toString('base64');
                    sock.write('GET /ws HTTP/1.1\r\nHost: 127.0.0.1:' + tport + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
                    // token via header não vale p/ WS de navegador; usa query na URL abaixo
                });
                let buf = '';
                const to = setTimeout(() => { sock.destroy(); reject(new Error('timeout WS')); }, 8000);
                sock.on('data', c => { buf += c.toString('utf8'); if (buf.includes('101') && buf.includes('tick')) { clearTimeout(to); sock.destroy(); resolve(buf); } });
                sock.on('error', e => { clearTimeout(to); reject(e); });
                // reconecta com token na query (o primeiro connect acima é substituído)
                sock.destroy();
                clearTimeout(to);
                const sock2 = net.connect(tport, '127.0.0.1', () => {
                    const key = crypto.randomBytes(16).toString('base64');
                    sock2.write('GET /ws?token=token-de-teste HTTP/1.1\r\nHost: 127.0.0.1:' + tport + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
                });
                const to2 = setTimeout(() => { sock2.destroy(); reject(new Error('timeout WS (com token)')); }, 8000);
                sock2.on('data', c => { buf += c.toString('utf8'); if (buf.includes('101') && buf.includes('tick')) { clearTimeout(to2); sock2.destroy(); resolve(buf); } });
                sock2.on('error', e => { clearTimeout(to2); reject(e); });
            });
            assert.ok(wsData.includes('101 Switching Protocols'), 'WS handshake 101');
            const fs = require('fs');
            const log = fs.existsSync(require('path').join(__dirname, '..', '.run', 'actions.log'))
                ? fs.readFileSync(require('path').join(__dirname, '..', '.run', 'actions.log'), 'utf8') : '';
            assert.ok(log.includes('"action":"control"'), 'actions.log deve registrar a ação de controle');
        } finally {
            tchild.kill();
        }
        console.log(`platform smoke OK (${process.platform}/${platform.id}): parsers + /api/os + /api/system + /api/insights + token/rate-limit/log`);
    } finally {
        child.kill();
    }
}

main().then(() => process.exit(0)).catch(e => { console.error('FAIL:', e.message); process.exit(1); });
