'use strict';

// Histórico de CPU/memória compartilhado: o servidor registra uma amostra a
// cada /api/system (a UI busca a cada 5s), guarda até 30 min em memória e
// persiste em .run/history.json com escrita throttled. Os insights usam as
// amostras para alertas de uso sustentado.

const fs = require('fs');
const path = require('path');

const MAX_SAMPLES = 360;
const MAX_AGE_MS = 30 * 60000;
const FILE = path.join(__dirname, '.run', 'history.json');

const state = { samples: [], lastSave: 0 };

function loadHistory() {
    try {
        const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        const cutoff = Date.now() - MAX_AGE_MS;
        state.samples = (Array.isArray(raw.samples) ? raw.samples : [])
            .filter(x => x && Number.isFinite(x.t) && x.t >= cutoff && Number.isFinite(x.cpu) && Number.isFinite(x.mem))
            .slice(-MAX_SAMPLES);
    } catch (e) { state.samples = []; }
    return state.samples;
}

function recordSample(cpu, mem) {
    state.samples.push({ t: Date.now(), cpu: Number(cpu) || 0, mem: Number(mem) || 0 });
    const cutoff = Date.now() - MAX_AGE_MS;
    while (state.samples.length && (state.samples[0].t < cutoff || state.samples.length > MAX_SAMPLES)) state.samples.shift();
    if (Date.now() - state.lastSave > 30000) {
        state.lastSave = Date.now();
        try {
            fs.mkdirSync(path.dirname(FILE), { recursive: true });
            fs.writeFileSync(FILE, JSON.stringify({ samples: state.samples }));
        } catch (e) { /* ignore */ }
    }
    return state.samples;
}

function getSamples() { return state.samples; }

// Alertas por uso sustentado: médias sobre a janela inteira das amostras,
// exigindo cobertura mínima para não alertar por amostragem curta.
function sustainedAlerts(samples, now) {
    const out = [];
    const arr = (samples || []).filter(x => x && Number.isFinite(x.t));
    if (!arr.length) return out;
    const end = Number.isFinite(now) ? now : arr[arr.length - 1].t;
    const spanMs = end - arr[0].t;
    if (arr.length < 20 || spanMs < 10 * 60000) return out;
    const avgCpu = arr.reduce((s, x) => s + (Number(x.cpu) || 0), 0) / arr.length;
    const avgMem = arr.reduce((s, x) => s + (Number(x.mem) || 0), 0) / arr.length;
    const mins = Math.round(spanMs / 60000);
    if (avgCpu >= 85 && avgMem >= 80) {
        // pressão combinada sustentada é o sinal mais forte (um alerta só)
        out.push({ level: 'crit', kind: 'both', avg: Math.round(avgCpu), avgMem: Math.round(avgMem), mins });
        return out;
    }
    if (avgCpu >= 85) out.push({ level: avgCpu >= 95 ? 'crit' : 'warn', kind: 'cpu', avg: Math.round(avgCpu), mins });
    if (avgMem >= 85) out.push({ level: 'warn', kind: 'mem', avg: Math.round(avgMem), mins });
    return out;
}

loadHistory();

module.exports = { loadHistory, recordSample, getSamples, sustainedAlerts, _state: state };
