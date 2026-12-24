# AGENTS.md — ControlApps

Este repositório é uma aplicação Node.js pura (sem dependências npm), para
**Linux e Windows**. Antes de instalar, executar ou alterar qualquer coisa,
leia e siga **[AI-INSTALL.md](AI-INSTALL.md)** — guia passo a passo para uma IA
subir a aplicação na máquina do usuário sem erros (detecção de SO, Node ≥ 18,
`npm test`, `npm start`, verificação em `http://127.0.0.1:5555`, troubleshooting).

Resumo rápido:

```bash
git clone https://github.com/saimonsp/controlapps.git
cd controlapps
npm test    # deve passar antes de subir
npm start   # http://127.0.0.1:5555
```

Regras importantes (detalhes no AI-INSTALL.md):

- Mantenha o padrão `127.0.0.1` — a autenticação (`CONTROLAPPS_TOKEN`) é
  opcional e desligada por padrão; só mude `CONTROLAPPS_HOST` avisando o
  usuário e recomendando `CONTROLAPPS_TOKEN`.
- Config pessoal de projetos vai em `apps.local.json` (ignorado pelo git),
  nunca no `apps.json` versionado.
- Código específico de SO fica em `platform/` (`linux.js`/`windows.js`/`common.js`);
  `server.js`/`smart.js`/`apps.js` não testam `process.platform` diretamente.
- Valide com `npm test` antes de commitar; CI roda em ubuntu+windows a cada push/PR.
