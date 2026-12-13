'use strict';

// Único ponto de seleção de plataforma do projeto. server.js/smart.js/apps.js
// importam daqui e nunca testam process.platform por conta própria.

module.exports = process.platform === 'win32'
    ? require('./windows')
    : require('./linux');
