# ControlApps - Gerenciador de Serviços (Linux e Windows)

Aplicação web **local e simples** para monitorar recursos, listar serviços/portas,
controlar serviços do sistema (systemd no Linux, serviços do Windows), gerenciar
containers Docker e ver o hardware da máquina.
Node.js puro (sem frameworks e sem dependências npm). No Linux usa scripts Bash
internos; no Windows usa ferramentas nativas (`os`/`fs` do Node, `netstat`,
`tasklist`, `sc.exe` e PowerShell/CIM sob demanda, com cache).

**Versão 1.13.0** — requer Node.js ≥ 18 (único pré-requisito, nos dois sistemas).

## Início rápido

### Passo a passo (Linux)

1. Instale o **Node.js ≥ 18** e confira no terminal:

   ```bash
   node --version    # deve responder v18.x ou maior (ex.: v20.11.0)
   ```

2. Entre na pasta do projeto e rode a verificação rápida (sobe o servidor numa
   porta temporária e valida os endpoints — não precisa de dependências):

   ```bash
   git clone https://github.com/saimonsp/controlapps.git
   cd controlapps
   npm test
   # saída esperada: platform smoke OK (linux/linux): parsers + /api/os + /api/system + /api/insights + token/rate-limit/log
   ```

3. Inicie o servidor e **mantenha esse terminal aberto** enquanto usa:

   ```bash
   npm start
   # saída esperada: ControlApps rodando em http://127.0.0.1:5555
   ```

4. Abra **http://127.0.0.1:5555** no navegador. Para encerrar: `Ctrl+C` no terminal.

### Passo a passo (Windows — PowerShell ou Prompt de Comando)

1. Instale o **Node.js ≥ 18** (nodejs.org) e confira (feche e reabra o terminal
   depois de instalar, para o `PATH` atualizar):

   ```powershell
   node --version    # deve responder v18.x ou maior
   ```

2. Entre na pasta do projeto e rode a verificação rápida:

   ```powershell
   git clone https://github.com/saimonsp/controlapps.git
   cd controlapps
   npm test
   # saída esperada: platform smoke OK (win32/windows): parsers + /api/os + /api/system + /api/insights + token/rate-limit/log
   ```

3. Inicie de um dos dois jeitos (**mantenha a janela aberta** enquanto usa):

   ```powershell
   npm start
   ```

   ou duplo clique em `scripts\windows\start-controlapps.bat`.

4. Abra **http://127.0.0.1:5555** no navegador. Para encerrar: `Ctrl+C` na janela.

### Se algo der errado

| Sintoma | Causa provável | Correção |
|---|---|---|
| `node` não é reconhecido | Node não instalado ou terminal aberto antes da instalação | Reinstale o Node ≥ 18 e reabra o terminal |
| `EADDRINUSE` / porta ocupada | Outro programa na 5555 | Rode com outra porta: `CONTROLAPPS_PORT=5556 node server.js` (Linux) ou `$env:CONTROLAPPS_PORT=5556; node server.js` (PowerShell) |
| Página não abre na rede local | Padrão é só `127.0.0.1` (só esta máquina) | Use `CONTROLAPPS_HOST=0.0.0.0` **só na rede confiável de casa** (sem autenticação — ver Notas) e libere a porta no firewall se ele perguntar |
| Aba Docker diz “não está rodando” | Daemon parado (normal, não é erro) | Linux: `sudo systemctl start docker` · Windows: abra o Docker Desktop (ver screenshot na galeria) |
| Ação em serviço do sistema falha por permissão | Exige sudo (Linux) ou administrador (Windows) | Rode o terminal como administrador/sudo; serviços **do usuário** (`--user`) não precisam |

Por padrão o servidor escuta **apenas em `127.0.0.1`** (somente esta máquina).
Variáveis de ambiente:

| Variável | Padrão | Descrição |
|----------|--------|-----------|
| `CONTROLAPPS_HOST` | `127.0.0.1` | Interface de escuta. Use `0.0.0.0` para acessar pela rede local (não recomendado sem autenticação — ver Notas). |
| `CONTROLAPPS_PORT` | `5555` | Porta HTTP. |
| `CONTROLAPPS_PROJECTS_DIR` | `~/projects` | Diretório de projetos da aba Apps (alternativa ao `dir` do `apps.json`, que aceita `~/projects`). |
| `CONTROLAPPS_TOKEN` | *(vazio)* | Token de autenticação das APIs. Sem ele, uso local continua como antes. Com ele, toda chamada `/api/*` exige o header `Authorization: Bearer <token>` (na interface: botão **Token** no cabeçalho). Obrigatório na prática se usar `CONTROLAPPS_HOST=0.0.0.0`. |

Exemplo (LAN):

```bash
CONTROLAPPS_HOST=0.0.0.0 node server.js
```

### Opcional no Windows: iniciar no logon (desligado por padrão)

```powershell
schtasks /Create /SC ONLOGON /TN ControlApps /TR "cmd /c cd /d %USERPROFILE%\projects\controlapps && node server.js"
```

Remova com `schtasks /Delete /TN ControlApps`. Só faça isso se quiser o painel
sempre ligado; o padrão continua sendo iniciar manualmente.

### Opcional: rodar como serviço do usuário (systemd, Linux)

```bash
cp controlapps.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now controlapps.service
```

Ajuste `WorkingDirectory`/`ExecStart` no arquivo se o projeto estiver em outro caminho.

## Para IAs instalarem automaticamente 🤖

Qualquer assistente de IA (Claude, ChatGPT, Copilot, Cursor, agentes locais etc.)
consegue subir o ControlApps na sua máquina sozinho: basta apontar para o arquivo
**[`AI-INSTALL.md`](AI-INSTALL.md)** deste repositório (ou [`AGENTS.md`](AGENTS.md),
que indica esse caminho). Ele traz o passo a passo determinístico para Linux e
Windows — detecção do SO, conferência do Node ≥ 18, `npm test`, `npm start`,
verificação em `http://127.0.0.1:5555`, personalização via `apps.local.json` e
troubleshooting — para a IA executar sem erros e sem expor o serviço na rede.

## Ajudar a testar no Windows 🪟

Se você usa Windows e topa testar: siga o **[guia de teste para voluntários](TESTING-WINDOWS.md)**
(~10 min, sem administrador — baixar, `npm test`, subir, passar pelas abas) e poste
o resultado no **[issue de acompanhamento](https://github.com/saimonsp/controlapps/issues/new?template=windows-test.yml)**
(uma cópia do modelo por máquina, com prints se algo falhar). O objetivo é validar
a paridade Windows × Linux em máquinas reais antes de declarar o suporte completo.

## Telas do sistema

Capturas de **exemplo com dados 100% fictícios** (máquina Windows de exemplo: hosts, IPs `192.0.2.x`, MACs `02:00:…`, apps e hardware inventados) — servem só para mostrar onde clicar em cada tela, sem nenhum dado de máquina real.

**Dashboard** — score de desempenho, total liberável com segurança, selos de segurança dos insights e os cards de CPU/memória/disco/rede:

![Dashboard com insights inteligentes, score e cards de CPU, memória, disco e rede](docs/images/dashboard.jpg)

**Serviços** — cada porta/serviço identificado (nome, PID, dono) com selo 👤 **Usuário** ou 🖥 **Sistema**. Marque “Mostrar também itens não-web” para ver bancos/DNS/impressão; a busca filtra por nome/porta:

![Aba Serviços com portas identificadas e selos Sistema/Usuário](docs/images/services.jpg)

**Apps** — projetos detectados com status, porta/URL e selo de escopo; **Iniciar** instala dependências faltantes antes de subir:

![Aba Apps com projetos, status e selo de escopo](docs/images/apps.jpg)

**Otimizar** — nada roda automaticamente: clique em **Analisar agora**, confira item a item e confirme cada limpeza (o botão **Encerrar** dos processos pede confirmação):

![Aba Otimizar com memória do sistema e maiores processos](docs/images/optimize.jpg)

**Hardware** — sistema/BIOS/placa-mãe, CPU, GPU, áudio, rede, discos, RAM, bateria e temperaturas (carregado só na primeira abertura da aba):

![Aba Hardware com dados do sistema, BIOS, placa-mãe e processador](docs/images/hardware.jpg)

**Docker** — containers rodando/parados com imagem, portas publicadas e ações (com o daemon parado, a aba mostra como subir em cada SO e se atualiza sozinha):

![Aba Docker com daemon parado e instruções para Linux e Windows](docs/images/docker.jpg)

**Carregamento** — enquanto os dados são buscados, o loader de “computador sendo escaneado” substitui os spinners; nas ações em andamento aparecem duas engrenagens:

![Loader de computador sendo escaneado durante o carregamento](docs/images/loading-scan.jpg)

## Estrutura

```
controlapps/
├── server.js                    # Servidor Node.js (HTTP puro + WebSocket /ws, porta 5555)
├── apps.js                      # Detecção, status e controle dos apps do diretório de projetos
├── smart.js                     # Análise/limpeza de memória e disco (aba Otimizar) e insights
├── history.js                   # Histórico persistido de CPU/memória (.run/history.json) e alertas sustentados
├── platform/                    # Adapter por SO (único ponto com código específico)
│   ├── index.js                 # Seleciona linux.js ou windows.js por process.platform
│   ├── linux.js                 # /proc, bash/scripts, systemctl, journalctl, ss/df/ps
│   ├── windows.js               # os/fs.statfs, netstat, tasklist, sc.exe, PowerShell/CIM (com cache)
│   └── common.js                # Helpers e parsers puros (testáveis em qualquer SO)
├── apps.json                    # Config: diretório de projetos, labels/urls/portas e overrides
├── servers.json                 # Template para multi-servidor (config real vai em servers.local.json)
├── package.json                 # scripts.start/test; sem dependências
├── controlapps.service          # Unidade systemd --user opcional
├── .run/                        # Pidfiles, logs, actions.log e history.json (gerado em execução)
├── public/
│   ├── index.html               # Frontend completo (HTML/CSS/JS em um arquivo)
│   └── vendor/fa/               # Font Awesome vendorizado (CSS + fonte sólida locais, sem CDN)
├── docs/images/                 # Screenshots das telas usados neste README
├── scripts/
│   ├── list_services.sh         # (Linux) Lista portas escutando e serviços systemd
│   ├── control_service.sh       # (Linux) sudo systemctl start/stop/restart
│   ├── system_info.sh           # (Linux) CPU, RAM, disco, rede, processos
│   ├── hardware_info.sh         # (Linux) BIOS, chipset, GPU, discos, RAM, bateria, termômetro
│   ├── windows/start-controlapps.bat  # (Windows) Inicia o servidor com duplo clique
│   └── test-platform.js         # Smoke multiplataforma (npm test)
├── AGENTS.md                    # Regras do repositório para assistentes de IA
├── AI-INSTALL.md                # Guia determinístico de instalação para IAs
├── TESTING-WINDOWS.md           # Guia de teste voluntário no Windows
├── CHANGELOG.md
└── README.md
```

## Funcionalidades

### Aba Dashboard
- CPU (uso, modelo, núcleos, load), memória RAM/swap, disco e inodes, tráfego de rede total e por interface (IP, MAC, pacotes, erros, drops)
- **Mini-gráfico de histórico** de CPU e memória (servidor guarda até 30 min de amostras a cada chamada e persiste em `.run/history.json`; ao recarregar, o gráfico já volta preenchido)
- Top processos por CPU e por memória
- **Insights inteligentes (plano seguro de desempenho)**: pontuação estimada de desempenho (0–100) e recomendações priorizadas por severidade e impacto, cada uma com atalho para a aba de ação e selo de segurança — **Seguro** (só caches recriáveis, temporários antigos, logs além da meta e itens Docker não usados; nunca toca documentos/projetos/arquivos pessoais), **Atenção** (conferir antes, ex.: fechar salvando o trabalho ou volumes Docker órfãos que podem conter dados) ou Informativo. Sinais: memória disponível/maior consumidor/swap/zumbis, carga da CPU instantânea e sustentada (load 1/5/15 min) e maior processo por CPU, disco cheio e inodes, temperatura (throttling), tempo ligado e unidades systemd com falha; o resumo mostra quanto dá para liberar **com segurança** sem perda de dados. Nenhum insight apaga nada sozinho — toda limpeza acontece na aba Otimizar, item a item, com confirmação. E o botão de cada insight **já abre o destino filtrado/destacado** com o que foi encontrado: zumbis listados na aba Serviços (com o PID do pai), processo de memória/CPU destacado na tabela, categoria de cache/dispace destacada (demais esmaecidas) no Otimizar, seção de temperatura no Hardware e só as unidades com falha em Serviços. Calculado ao abrir a página, a cada 60s (cache de 55s) ou pelo botão Atualizar — regras locais, sem IA externa (funciona offline)
- Atualização automática a cada 5s, com botão **Pausar/Retomar** e **Atualizar agora**

### Aba Serviços
- Portas TCP escutando (processo/PID) e serviços do sistema (systemd no Linux — sistema **e** `systemctl --user` —; serviços do Windows via `sc.exe`); filtro por nome/porta, com opção de mostrar também itens não-web (banco de dados, DNS, impressão…)
- **Tudo identificado, com selo de escopo**: cada item mostra **Usuário** (👤) ou **Sistema** (🖥) mais o dono (username). Quando o `ss` não revela o processo (porta de outro usuário/root), o Linux tenta, em ordem: `/proc` (comm/cmdline/uid do PID), inode do socket → PID, unidade systemd pelo cgroup (`ss -e`), porta declarada na linha de comando de outro processo e, por último, assinatura de porta conhecida (marcada como “identificado pela porta”, sem botões de matar quando não há PID visível). No Windows o PID vem do `netstat -ano` e o nome do `tasklist`/snapshot de processos
- Ações com confirmação: encerrar processo (`kill -9` no Linux, `taskkill /T` no Windows), iniciar/parar/reiniciar serviço do sistema
- Atualização a cada 12s (sem redesenhar a lista se nada mudou)

### Aba Docker
- Lista todos os containers deste host (`docker ps -a`), rodando ou parados, com imagem, portas e status
- Iniciar/parar/reiniciar container (com confirmação); carrega na primeira abertura e atualiza a cada 12s
- Requer o Docker acessível ao usuário que roda o ControlApps

### Aba Hardware
- Sistema/BIOS/placa-mãe, CPU detalhada (MHz, cache, flags), GPU, áudio, rede PCI, USB, discos (`lsblk`), slots/tipo/velocidade da RAM, bateria, temperaturas/ventoinhas e chipset
- Carregada sob demanda na primeira abertura da aba; atualiza a cada 30s depois disso

### Aba Apps
- Lista os aplicativos do diretório de projetos (`apps.json`, padrão `~/projects`), detectando o tipo (Node.js, Python, Docker, script, estático) e subprojetos iniciáveis (ex.: `projeto-pai/subprojeto`); cada app tem selo **Usuário/Sistema** conforme quem o inicia (projeto comum = usuário; serviço do sistema via `systemctl` sem `--user`/`sc.exe` = sistema)
- Status em tempo real: rodando (processo, porta ou `docker compose`) ou parado; badge “Sem comando” quando não há como iniciar
- **Iniciar** instala antes as dependências que faltam (`npm install`/`pnpm install` sem `node_modules`; `python -m venv` + `pip install -r requirements.txt` sem venv — `python3` no Linux, `python` no Windows) e só então sobe o app
- **Parar** encerra a árvore inteira de processos (SIGTERM→SIGKILL no Linux; `taskkill /T` no Windows, em todos os dependentes/workers); para Docker usa `docker compose down`
- Botão **Abrir** leva à URL do app (definida em `apps.json` ou derivada da porta), com **copiar URL** ao lado; busca por nome/porta/caminho, filtros Todos/Rodando/Parados e ordenação com os rodando primeiro
- Carregada sob demanda na primeira abertura e atualiza a cada 12s; logs e pidfiles em `.run/`
- O próprio ControlApps aparece na lista mas não pode se parar por aqui

### Aba Otimizar
- Análise de memória (disponível/cache/buffers/swap, top processos por RSS, zumbis) e de disco **apenas ao clicar em “Analisar agora”** (nunca automática ao abrir a aba); cada item tem seu próprio botão de ação, sempre com confirmação individual antes de apagar
- Categorias limpáveis com botão próprio por item: cache do usuário (Linux: `~/.cache` por subdiretório; Windows: caches conhecidos de navegadores/Discord/Spotify/pip em `%LOCALAPPDATA%`), cache do npm, temporários antigos (+7 dias; `/tmp` e `/var/tmp` no Linux, `%TEMP%` no Windows), imagens/cache de build do Docker (`prune`, sem afetar containers em uso) e, no Linux, journal do usuário (vacuum para 200 MB). Volumes órfãos do Docker também têm botão próprio, mas são tratados como “conferir antes”: um volume sem container pode conter dados de um projeto já removido
- **Arquivos grandes** (≥100 MB) e **duplicados** (mesmo tamanho + hash SHA-256 em Downloads/Documentos/Pictures/Music/Videos/projects; a 1ª cópia de cada grupo é mantida) selecionáveis individualmente, com economia estimada
- No Linux, journal do sistema e cache do dnf aparecem como informativos (precisam de sudo); a limpeza é restrita a `$HOME`, `/tmp` e `/var/tmp` (no Windows: `%USERPROFILE%` e `%TEMP%`), com validação de caminho (symlinks/junctions recusados)
- “Liberar cache do sistema” no Linux executa `sync` + `drop_caches` (exige sudo; sem senha, exibe o comando para o terminal); no Windows apenas exibe a orientação de que o sistema gerencia a memória sozinho. Processos do próprio usuário na lista de memória ganham botão **Encerrar** (SIGTERM→SIGKILL no Linux, `taskkill` no Windows, com confirmação) — processos de outros usuários mostram apenas o selo “outro usuário”

### Geral
- Atalhos de teclado: `1`–`6` trocam de aba, `/` busca em Serviços/Apps, `R` atualiza, `P` pausa; setas/Home/End nas abas; aba ativa fica na URL (`#dashboard`, `#services`, `#docker`, `#hardware`, `#apps`, `#optimize`)
- Banner de erro com “Tentar novamente” (dados bons já exibidos são preservados), toasts de ação, layout responsivo
- **Tema claro/escuro** (botão no cabeçalho, salva a preferência) e **Exportar CSV** (relatório de sistema/portas/serviços/top processos/insights via botão na toolbar ou `GET /api/export.csv`)
- Loaders temáticos: **computador sendo escaneado** nos carregamentos de dados e **duas engrenagens** nas ações em andamento (CSS/SVG inline, sem dependência; respeita `prefers-reduced-motion`)

## APIs

| Endpoint | Método | Descrição |
|----------|--------|-----------|
| `/api/system` | GET | Info do sistema (CPU, RAM, disco, rede, processos) |
| `/api/hardware` | GET | Info de hardware (BIOS, chipset, GPU, etc.) |
| `/api/list` | GET | Lista portas escutando e serviços do sistema (campo `systemd` mantido por compatibilidade) |
| `/api/os` | GET | Nome do sistema operacional |
| `/api/docker` | GET | Lista containers (`docker ps -a`); `available:false` se o Docker não responder |
| `/api/apps` | GET | Lista aplicativos do diretório de projetos com status (`running`, `status`, `pid`, `depsMissing`) |
| `/api/control` | POST | Controlar serviço do sistema `{action, service}` (`start`/`stop`/`restart`; Linux: `sudo systemctl`, Windows: `sc.exe`) |
| `/api/kill` | POST | Encerrar processo `{pid}` (Linux: `sudo kill -9`; Windows: `taskkill /PID /T /F`) |
| `/api/restart-port` | POST | Reiniciar processo `{pid}` da porta de verdade: captura comando/cwd do processo, encerra e sobe de novo igual, conferindo se a porta volta (se não der para identificar o comando, apenas encerra e avisa) |
| `/api/docker-control` | POST | `{action, container}` com `action` = `start`/`stop`/`restart` |
| `/api/apps-control` | POST | `{id, action}` com `action` = `start`/`stop`/`restart` de um app do diretório de projetos |
| `/api/optimize/scan` | GET | Análise de memória/disco (categorias limpáveis, arquivos grandes, duplicados, Docker) |
| `/api/optimize/run` | POST | Executa a limpeza selecionada `{actions:[{type, target}]}` da aba Otimizar |
| `/api/export.csv` | GET | Relatório CSV (sistema, portas, serviços, top processos, insights) |
| `/api/servers` | GET | Instâncias configuradas (`servers.local.json`) + proxy `GET /api/servers/:id/system` para monitorar outro PC |
| `/api/terminal/run` | POST | Terminal web **desligado por padrão** (requer `CONTROLAPPS_TERMINAL=1` + token) |
| `/ws` | WS | Push de tick a cada 5s para o Dashboard atualizar sem polling próprio |
| `/api/insights` | GET | Insights inteligentes: `score` (0–100), `summary` (`safeReclaimBytes`, `attentionReclaimBytes`, contadores) e itens com `level`, `safety` (`seguro`/`atencao`/`informativo`), `impact` e `gainBytes` estimável (regras locais; `?force=1` recalcula na hora) |

## Notas técnicas e de segurança

- Backend: Node.js puro (`http`, `fs`, `child_process.execFile`) — sem dependências npm. Frontend: HTML único, CSS/JS vanilla, Font Awesome vendorizado em `public/vendor/` (nenhum recurso externo; funciona offline).
- O servidor estático serve apenas arquivos dentro de `public/` (paths fora disso retornam 403).
- Autenticação opcional por token (`CONTROLAPPS_TOKEN`, ver envs acima) + rate limiting (30 ações de controle/minuto por IP, HTTP 429) nas APIs de controle; toda ação de controle é registrada em `.run/actions.log`. Sem token, pensado para uso na própria máquina. As ações usam `sudo` (Linux) ou as permissões do usuário atual (Windows; serviços do sistema podem exigir administrador — o erro é exibido, sem elevação automática), então mantenha o padrão `127.0.0.1`. Se usar `CONTROLAPPS_HOST=0.0.0.0`, qualquer dispositivo da LAN poderá parar serviços — considere autenticação antes disso.
- O histórico de CPU/memória é mantido pelo servidor (até 30 min em memória e persistido em `.run/history.json`), então o gráfico já volta preenchido ao recarregar a página.
- Aba Apps: configuração em `apps.json` — `dir` (diretório de projetos), `exclude` e `apps` (override por id com `label`, `url`, `porta`, `start`, `stop`, `enabled:false`). Para a sua configuração pessoal (labels/unidades dos seus projetos), **copie `apps.json` para `apps.local.json` e edite esse arquivo**: ele é ignorado pelo git e tem precedência sobre o versionado (mescla por app). Iniciar/parar roda com as permissões do usuário do ControlApps; saída fica em `.run/logs/` e pid em `.run/`.

## Limitações conhecidas

- “Reiniciar” um processo de porta religa pelo comando capturado do próprio processo; se ele não for legível (outro usuário sem permissão) ou falhar, religue manualmente pelo terminal/serviço.
- A aba Docker depende do CLI/daemon Docker e da permissão do usuário.
- Monitoramento multi-servidor (`servers.local.json` + `/api/servers/:id/system`) cobre o Dashboard (sistema/métricas); ações de controle continuam locais em cada instância.
- Windows, sem equivalência segura nesta UI: temperatura via sensores (exige driver/admin), inodes (NTFS não expõe), vacuum do journal (Event Log não é limpo pela UI) e `drop_caches` — esses itens aparecem como `N/A`/informativos, nunca com dado fingido. A paridade foi validada por parsers/smoke automatizados; o teste final em máquina Windows real ainda está pendente (ver TODO).

## Licença

MIT — veja [LICENSE](LICENSE). Sinta-se à vontade para usar, modificar e compartilhar.
