# TODO - ControlApps

_Atualizado em 2026-12-13 (pós-publicação): **repo público `github.com/saimonsp/controlapps`** (MIT, tag/Release `v1.8.0`, histórico público começa no commit único da 1.8.0; origem privada preservada em `controlapps-private` + branch local `backup/pre-public-rewrite`). Imagens do README são **fictícias de exemplo** (mock Windows, sem dados da máquina real) e a config pessoal vai em `apps.local.json` (ignorado). `main`/`develop` protegidas por rulesets (CI ubuntu+windows obrigatória na `main`, via PR). Pendências: merge do PR #1 (`develop→main`) e o teste final numa máquina Windows real com sessão interativa/admin. Fora do serviço systemd `--user` (Linux) o servidor não sobe sozinho após reboot._

## Pendente imediato

- [x] **PR #1 `develop → main` mergeado** (`6b2f624`, via `--admin`): os eventos push/pull_request não geraram runs no repo novo (checks do PR ficaram “não reportados”), mas o `workflow_dispatch` no mesmo SHA passou ubuntu+windows antes do merge; CI da `main` confirmada verde também via dispatch
- [x] **Trigger push/pull_request investigado**: no repo público novo, push (HTTPS, SSH e via API) e PR não geram evento/run (confirmado com branch de teste `feature/ci-trigger-check`, já apagada); o mesmo push no repo privado antigo dispara normalmente — parece anomalia/limitação do repo recém-criado no GitHub. **Workaround vigente**: validar com `gh workflow run smoke.yml --ref <branch>` (verde ubuntu+windows) e mergear PRs com `--admin` (bypass da ruleset só via PR). Revisitar se o GitHub normalizar os eventos

- [x] Diff revisado e commitado seguindo gitflow: `feature/windows-linux-loaders` → `develop` → release `1.8.0` na `main` (tag `v1.8.0`)
- [x] Regressão da camada multiplataforma no Linux (2026-12-13): sintaxe de todos os arquivos OK; `npm test` OK (parsers netstat/tasklist/CPU + boot `/api/os`/`/api/system`/`/api/insights`); HTTP 200 em todos os GETs; `/api/optimize/scan` completo OK; validações 400 mantidas
- [x] Smoke manual da 1.7.0 com o servidor rodando em `127.0.0.1:5555` (2026-12-13): sintaxe OK (`node --check` em `server.js`/`smart.js`/`apps.js`); HTTP 200 em `/`, `/api/system`, `/api/os`, `/api/list` (8 portas + 41 systemd), `/api/apps` (26 apps), `/api/hardware`, `/api/insights?force=1` (score 94, ~8,36 GB liberáveis com segurança) e `/api/optimize/scan` (~47 s — esperado, é a varredura completa); validações retornam 400 para payloads inválidos (`/api/kill`, `/api/docker-control`, `/api/apps-control`, `/api/optimize/run`); traversal codificado não serve arquivo fora de `public/`; Docker com daemon parado responde `available:false` sem quebrar as abas

## Loaders temáticos no lugar dos spinners (feito em 2026-12-13, na 1.8.0)

- [x] Loader "computador sendo escaneado" (monitor + feixe varrendo a tela + barras, CSS/SVG inline) nos estados de carregamento: Dashboard/insights, Serviços, Docker, Apps, Hardware e análise da aba Otimizar — via `scanLoader()`/`data-scan-loader` em `public/index.html`
- [x] Loader "duas engrenagens girando juntas" (sentidos opostos) nas ações em andamento: botões ocupados de Insights/Serviços/Docker/Apps/Otimizar — via `gearsLoader()`
- [x] Leve e acessível: sem dependência nova; `prefers-reduced-motion` congela as animações (regra global já existente); `role="status"`/`aria-label` nos scans e texto `sr-only` nas engrenagens sem rótulo visível
- [x] Verificado: sintaxe do JS inline OK (`node --check`), nenhum `fa-spinner`/`fa-circle-notch` restante, captura headless (Firefox) do Dashboard confirmando o scan renderizado

## Windows + Linux sem perda de funcionalidade, mantendo leve (implementado em 2026-12-13, entra na 1.8.0)

Plano: **uma única base Node puro, zero dependência nova** (sem Electron/framework). O frontend e os contratos JSON atuais (`/api/system`, `/api/list`, `/api/hardware`, `/api/insights`, `/api/optimize/*`, `/api/apps*`) ficam congelados; só muda quem produz os dados por baixo.

- [x] Camada `platform/` criada (`index.js` seleciona por `process.platform`; `linux.js` extrai `/proc`/`systemctl`/`journalctl`/scripts atuais, `windows.js` implementa as mesmas assinaturas com ferramentas nativas, `common.js` reúne helpers/parsers puros) — frontend e contratos JSON inalterados
- [x] Dashboard/Hardware no Windows: `os.*` + CPU por amostragem de `os.cpus()` e histórico em memória para load 1/5/15 equivalente, disco via `fs.statfsSync`, rede via `os.networkInterfaces()` + `Get-NetAdapterStatistics` (cache 4 s), hardware via CIM (`Win32_Processor`/`BaseBoard`/`VideoController`/`DiskDrive`/`PhysicalMemory`/bateria) — sem equivalente confiável (temperatura, inodes NTFS, flags) volta `N/A`/`null`
- [x] Serviços/portas no Windows: portas via `netstat -ano` (+ `tasklist` para nomes), serviços via `Get-Service` (rodando ou automáticos) e controle via `sc.exe` (restart = stop+start); matar/árvore via `taskkill /PID /T` — sem elevação automática a administrador, erro de permissão é exibido
- [x] Otimizar no Windows: `%TEMP%`/`%LOCALAPPDATA%\Temp` antigos, caches conhecidos de navegadores/Discord/Spotify/pip em `%LOCALAPPDATA%` (ação `cachePath` validada como a do Linux), cache do npm em `%LOCALAPPDATA%\npm-cache`, Docker igual; journal/dnf/`drop_caches` sem equivalente seguro — `freeMemCache` só orienta, nada é apagado
- [x] Insights no Windows: CPU sustentada pelo histórico em memória (limiares de uso %), unidades `failed` viram serviços automáticos parados, `validateDeletable` com áreas `%USERPROFILE%`/`%TEMP%` e comparação sem diferenciar caixa
- [x] Apps no Windows: `iniciar.bat`/`app.bat`/`start.bat`/`run.bat`, venv em `venv\Scripts\python.exe`, `python` (não `python3`), `npm`/`pnpm` via `cmd.exe`, serviço do Windows (`sc.exe`) quando configurado substitui unidade systemd nas checagens de dependências, parar via `taskkill /T`; `apps.json` aceita `"dir": "~/projects"` (já ajustado no arquivo versionado)
- [x] Execução no Windows: `node server.js` continua sendo o caminho principal; `scripts/windows/start-controlapps.bat` para duplo clique; logon automático via Agendador de Tarefas fica **manual/opcional** (documentado no README, desligado por padrão)
- [x] Smoke automatizado local: `npm test` (`scripts/test-platform.js`) valida parsers em qualquer SO e sobe o servidor (`/api/os`, `/api/system`, `/api/insights`) — pronto para CI `ubuntu-latest` + `windows-latest`
- [ ] **Teste final em máquina Windows real** (voluntários testando): acompanhamento no issue #8 do repo público (https://github.com/saimonsp/controlapps/issues/8, fixado) com o guia `TESTING-WINDOWS.md` e template “Teste no Windows” — fechar quando ≥2 máquinas (idealmente Win10+Win11) concluírem o checklist sem falhas bloqueantes (a CI `windows-latest` cobre sintaxe/parsers/boot HTTP, mas não sessão interativa/admin reais)

## Concluído na 1.13.0

- [x] **Alertas de uso sustentado**: médias do histórico (≥20 amostras/≥10 min) viram insights de pressão sustentada com destino filtrado
- [x] **Monitorar múltiplos servidores**: config local `servers.local.json` + proxy por ID configurado + seletor no Dashboard
- [x] **WebSocket para atualização em tempo real**: `/ws` com tick de 5s (stdlib, token via query) e cliente com reconexão
- [x] **Terminal web integrado (seguro por padrão)**: desligado salvo `CONTROLAPPS_TERMINAL=1` **e** token definidos; timeout/saída limitada/log de ações

## Concluído na 1.12.0

- [x] **Reiniciar de verdade o processo de uma porta**: captura argv/cwd/env (`/proc`) ou CommandLine (CIM), encerra (direto ou sudo/taskkill) e relança igual conferindo a porta; comprovado em E2E com servidor temporário (PID novo, mesma porta servindo)

## Concluído na 1.11.0

- [x] **Histórico de CPU/RAM mais longo e persistido**: servidor mantém até 360 amostras (30 min) em memória + `.run/history.json`, devolve em `/api/system.history` e o Dashboard volta com o gráfico preenchido (tela até 120 amostras/~10 min)
- [x] **Exportar relatório (CSV)**: botão na toolbar + `GET /api/export.csv` (respeita o token)
- [x] **Tema claro/escuro**: alternância no cabeçalho salva em `localStorage`, sem flash (script inline no `<head>`)

## Concluído na 1.9.0

- [x] **Insights com destino filtrado**: botão de cada insight abre a aba já filtrada/destacando o achado — zumbis em Serviços (lista `zombies` do `/api/list` com PID/pai/dono e “Encerrar pai”), falhas filtradas em Serviços, PID destacado no Otimizar (memória) e no Dashboard (CPU), categorias destacadas/esmaecidas no Otimizar, temperatura destacada no Hardware

## Concluído na 1.8.0 (junto aos loaders e à camada multiplataforma)

- [x] Selo **Usuário/Sistema** (👤/🖥) nas abas Serviços e Apps, com campo `scope`/`owner` vindo do backend (Linux: uid do `/proc` + unidades `--user`; Windows: sessão do processo)
- [x] Identificação de portas sem processo visível no `ss`: `/proc` (comm/cmdline/uid/cgroup), inode→PID, unidade systemd (`ss -e`), porta na cmdline alheia e assinatura de porta conhecida — validado no host real com **zero `unknown`** (incl. `passimd:27500` via cgroup, `systemd-resolved:53`, `cupsd:631`); sem PID visível os botões Matar/Encerrar ficam desabilitados
- [x] CI no GitHub Actions (`.github/workflows/smoke.yml`): sintaxe + `npm test` em `ubuntu-latest` e `windows-latest` (inclui `workflow_dispatch` para disparo manual)
- [x] **Repo público protegido**: `saimonsp/controlapps` público (MIT) criado a partir de snapshot limpo (commit único `6b672e7`); origem privada renomeada para `controlapps-private` (histórico antigo só lá + branch local `backup/pre-public-rewrite`). Rulesets ativas: `main-protected` (exige PR + checks `smoke (ubuntu-latest)`/`smoke (windows-latest)` estritos, sem approvals; admin só via PR) e `develop-protected` (sem force-push/delete); Release `v1.8.0` criada; descrição/topics atualizados
- [x] **Imagens fictícias no README**: todas as telas de `docs/images/` regeneradas de mock Windows de exemplo (host `notebook-exemplo`, IP `192.0.2.x`, MAC `02:00:…`, apps/hardware inventados) — zero dado da máquina real; galeria com legendas explica onde clicar e como executar em Linux/Windows
- [x] **Config pessoal fora do repo**: `apps.json` versionado genérico (só o ControlApps); `apps.local.json` (ignorado pelo git) criado a partir do antigo e mesclado com precedência em `loadConfig()` — os 26 apps locais continuam funcionando
- [x] **Guia para IAs instalarem sozinhas**: `AI-INSTALL.md` (passo a passo determinístico Linux/Windows com verificação e troubleshooting) + `AGENTS.md` apontando para ele + seção no README ensinando qualquer IA a subir a aplicação na máquina do usuário

## Concluído na 1.7.0
- [x] Insights como plano seguro de desempenho: score 0–100, total liberável com segurança, selos Seguro/Atenção/Informativo, impacto e ganho estimado por item
- [x] Novos sinais: carga sustentada (load 15 min), maior processo por CPU, inodes, temperatura/throttling, uptime longo e unidades systemd com falha
- [x] Removidos insights que pioravam o desempenho (sugerir iniciar Docker/apps parados)

## Concluído na 1.6.0
- [x] Insights inteligentes no Dashboard (regras locais com severidade e atalhos de ação)

## Concluído na 1.5.0
- [x] Otimização de memória prática sem sudo: encerrar processos pesados pela aba Otimizar

## Concluído na 1.4.1
- [x] Aba Otimizar sem análise automática ao abrir (só pelo botão Analisar agora)

## Concluído na 1.4.0
- [x] Aba Otimizar com botão de ação individual por item (decidir ação a ação)

## Concluído na 1.3.0
- [x] Aba Otimizar: analisar/limpar disco (caches, temporários, Docker, journal) com seleção e confirmação
- [x] Arquivos duplicados e grandes detectados para limpeza sob demanda
- [x] Otimização de memória: visão detalhada + liberar cache do sistema

## Concluído na 1.2.0
- [x] Aba Apps: listar/iniciar/parar/reiniciar aplicações do diretório de projetos e abrir pela URL
- [x] Instalar dependências na primeira inicialização (npm/pnpm, venv+pip)
- [x] Parar todos os processos dependentes (árvore de processos) ao parar um app
- [x] Logs e pidfiles em .run/; apps.json para labels/urls/portas/extras

## Concluído na 1.1.0
- [x] UX: pausar/retomar e forçar atualização, última atualização, banner de erro com retry
- [x] UX: modal de confirmação em ações destrutivas, estado ocupado nos botões, toasts seguros
- [x] UX: abas acessíveis por teclado (setas, 1–4), aba na URL (#dashboard/#services/#docker/#hardware)
- [x] UX: busca com limpar/contador, estados vazios claros, mostrar itens não-web
- [x] UX: responsivo mobile, foco visível, barras de progresso acessíveis, reduced-motion
- [x] Dashboard: mini-gráfico de histórico de CPU/memória (~2 min)
- [x] Aba Docker (listar/iniciar/parar/reiniciar containers)
- [x] Hardware carregado sob demanda (só na primeira abertura da aba)
- [x] Sem dependência de CDN: Font Awesome vendorizado, fonte do sistema
- [x] Servidor só em 127.0.0.1 por padrão (rede local apenas via CONTROLAPPS_HOST)
- [x] Proteção contra path traversal no servidor estático
- [x] package.json + service systemd --user opcional

## Prioridade alta (só se for expor na LAN)
- [x] Autenticação por token opcional antes de usar `CONTROLAPPS_HOST=0.0.0.0` — `CONTROLAPPS_TOKEN` exige Bearer em todas as `/api/*` (401 sem ele), botão **Token** na interface guarda na sessão; sem a variável o uso local continua sem fricção. Viaja em texto claro no HTTP: só em rede confiável (ou atrás de proxy HTTPS)
- [x] Rate limiting nas APIs de controle — 30 ações/minuto por IP (HTTP 429) em kill/restart-port/control/docker-control/apps-control/optimize/run
- [x] Log de ações realizadas — `.run/actions.log` (JSON por linha: timestamp, IP, ação, detalhe, sucesso) em todas as APIs de controle

## Prioridade média

## Prioridade baixa / ideias
- [x] Testes automatizados (smoke dos endpoints) — `npm test` (`scripts/test-platform.js`) criado na 1.8.0; CI ligada no GitHub Actions (ubuntu+windows) e exigida por ruleset na `main`
