# Changelog - ControlApps

## [Não lançado]

### Adicionado
- **Suporte ao teste voluntário no Windows**: guia `TESTING-WINDOWS.md` (checklist por aba em ~10 min, sem administrador), templates de issue “Teste no Windows” e “Bug report” em `.github/ISSUE_TEMPLATE/`, seção no README ligando ao guia/modelo de reporte e issue de acompanhamento fixado no repositório público (#8) para concentrar os resultados por máquina

## [1.13.0] - 2026-12-14

### Adicionado
- **Alertas de uso sustentado**: a partir do histórico de amostras do servidor, insights alertam pressão sustentada de CPU/memória (médias ≥85% por ≥10 min, combinadas viram alerta crítico único) com destino filtrado no Dashboard
- **Monitorar múltiplos servidores**: `servers.local.json` lista outras instâncias (`{name,url,token}`); `GET /api/servers` e o proxy `GET /api/servers/:id/system` (só IDs configurados) alimentam o seletor de servidor no Dashboard
- **WebSocket `/ws`**: push de tick a cada 5s para o Dashboard se atualizar (handshake RFC6455 só com stdlib, token via query quando ativo, reconexão automática no cliente)
- **Terminal web (desligado por padrão)**: painel na interface + `POST /api/terminal/run` só com `CONTROLAPPS_TERMINAL=1` **e** `CONTROLAPPS_TOKEN` definidos (timeout de 30s, saída limitada, ação registrada no log)

### Alterado
- `package.json` na versão 1.13.0

## [1.12.0] - 2026-12-14

### Adicionado
- **Reiniciar de verdade o processo de uma porta**: o botão virou **Reiniciar** e o endpoint captura comando/cwd/ambiente do processo (`/proc` no Linux, CIM no Windows), encerra e sobe de novo igual, conferindo se a porta volta a escutar (saída em `.run/restarts.log`); sem comando legível, apenas encerra e avisa para religar manualmente

### Corrigido
- `killPid` no Linux tenta o encerramento direto primeiro (processo do próprio usuário dispensa `sudo`, que falhava sem TTY) e só cai para `sudo kill -9` sem permissão

### Alterado
- `package.json` na versão 1.12.0

## [1.11.0] - 2026-12-14

### Adicionado
- **Histórico de CPU/RAM mais longo e persistido**: o servidor guarda amostras a cada `/api/system` (até 360 amostras/30 min, persistidas em `.run/history.json` com escrita throttled) e devolve em `history`; o gráfico do Dashboard foi de ~24 amostras (~2 min) para até 120 (~10 min na tela) e já volta preenchido ao recarregar a página
- **Exportar relatório (CSV)**: botão na toolbar e `GET /api/export.csv` geram CSV (sistema, CPU/memória/disco, redes, portas, serviços, zumbis, top processos e insights), respeitando o token quando ele está ativo
- **Tema claro/escuro**: botão no cabeçalho alterna o tema (variáveis CSS, salva em `localStorage`, aplicado antes da primeira pintura; padrão escuro)

### Alterado
- `package.json` na versão 1.11.0

## [1.10.0] - 2026-12-14

### Adicionado
- **Autenticação opcional por token + rate limiting + log de ações** (prioridade para uso em LAN): com `CONTROLAPPS_TOKEN` definido, todas as APIs `/api/*` exigem `Authorization: Bearer <token>` (HTTP 401 sem ele; comparação em tempo constante) e a interface ganhou o botão **Token** no cabeçalho para guardar o valor na sessão do navegador — sem a variável, o comportamento local continua o atual. As APIs de controle aceitam no máximo 30 ações/minuto por IP (HTTP 429) e toda ação (kill, controle de serviço/container/app, limpeza) é registrada em `.run/actions.log` (JSON por linha, com rotação simples de 1 MB)

### Alterado
- `package.json` na versão 1.10.0

## [1.9.0] - 2026-12-13

### Adicionado
- **Botões dos insights abrem o destino já filtrado**: cada insight carrega um `filter` (`GET /api/insights`) que o frontend aplica ao navegar — zumbis ganham lista própria na aba Serviços (PID, pai, dono e botão “Encerrar pai”; `/api/list` passa a retornar `zombies`), unidades com falha aparecem filtradas em Serviços, o processo de memória/CPU é destacado na tabela (Otimizar/Dashboard), categorias de disco (cache, npm, temporários, Docker, journal) são destacadas com as demais esmaecidas no Otimizar, e a temperatura é destacada no Hardware

### Alterado
- `package.json` na versão 1.9.0

## [1.8.0] - 2026-12-13

### Adicionado
- **Windows + Linux na mesma base leve**: camada `platform/` (`linux.js`/`windows.js`/`common.js`, selecionada em `platform/index.js`) concentra todo o código específico de SO; `server.js`/`smart.js`/`apps.js` e o frontend mantêm exatamente os mesmos contratos JSON/endpoints. No Windows: Dashboard/Hardware via `os`/`fs.statfsSync` + PowerShell/CIM com cache (processos, pagefile, adaptadores/estatísticas de rede, discos, RAM, bateria), portas via `netstat -ano`, serviços/controle via `sc.exe` (+ `Get-Service`), matar/árvore via `taskkill /T`, Otimizar sobre `%TEMP%`, caches conhecidos em `%LOCALAPPDATA%` e cache do npm, Apps com `.bat`, `venv\\Scripts\\python.exe`, `python` e `cmd.exe`; início por `npm start` ou duplo clique em `scripts/windows/start-controlapps.bat` (Node ≥ 18 continua sendo o único pré-requisito)
- **Loaders temáticos**: os spinners genéricos viraram um **computador sendo escaneado** (feixe varrendo a tela) nos carregamentos de página/dados e **duas engrenagens** girando em sentidos opostos nos botões de ação em andamento — só CSS/SVG inline, sem dependência nova, com `role="status"`/`aria-label` e respeito a `prefers-reduced-motion`
- Smoke multiplataforma repetível (`npm test`, `scripts/test-platform.js`): testa os parsers puros (netstat/tasklist/CPU) em qualquer SO e sobe o servidor para validar `/api/os`, `/api/system` e `/api/insights`; workflow no GitHub Actions (`.github/workflows/smoke.yml`) roda o mesmo smoke em `ubuntu-latest` e `windows-latest`
- **Identificação completa + selo de escopo (Usuário/Sistema)** nas abas Serviços e Apps: portas enriquecidas com dono (uid/username ou sessão no Windows), escopo e fonte da identificação (`ss`/`process`/`inode`/`unit`/`cmdline`/`port`) — no Linux tenta `/proc` (comm/cmdline/cgroup), mapa inode→PID, unidade systemd via `ss -e` e porta na linha de comando antes de cair na assinatura da porta; zero portas `unknown` sem tentativa. A lista do Linux passa a incluir unidades `systemctl --user` (controle com `scope` correto, sem sudo)

### Alterado
- Sem equivalência segura no Windows, nada é fingido: temperatura/inodes/journal/`drop_caches` voltam `null`/informativos e o “liberar cache do sistema” apenas orienta; `apps.json` aceita `"dir": "~/projects"` (padrão portável nos dois SOs); `package.json` na versão 1.8.0

### Nota de validação
- Regressão completa no Linux (sintaxe, `npm test`, endpoints e scan do Otimizar) e parsers do Windows validados pelo smoke; **teste final em máquina Windows real ainda pendente** — não declarar paridade total antes disso

## [1.7.0] - 2026-12-13

### Adicionado
- Insights inteligentes viram **plano seguro de desempenho**: `GET /api/insights` agora retorna `score` estimado (0–100), `summary` com `safeReclaimBytes` (espaço liberável **sem perda de dados**: caches recriáveis, temporários antigos, journal além da meta de 200 MB e itens Docker não usados) e `attentionReclaimBytes` (exige conferência antes, ex.: volumes Docker órfãos e journal do sistema via sudo); cada item ganha `safety` (`seguro`/`atencao`/`informativo`), `impact` (alto/médio/baixo) e `gainBytes` estimável, ordenado por severidade → impacto → ganho
- Novos sinais nos insights: carga da CPU instantânea e sustentada (load 1 e 15 min), maior processo por CPU (média de vida ≥ 60 s, para ignorar transitórios), pressão de inodes, temperatura alta com risco de throttling (`/sys/class/thermal`), uptime longo (reiniciar quando conveniente) e unidades systemd em estado `failed`
- Card no Dashboard exibe a pontuação colorida, o total liberável com segurança e selos por item (“Seguro · sem perda de dados”, “Atenção · conferir antes”, impacto e “libera ~X”); nenhum insight apaga nada sozinho — toda ação continua item a item, com confirmação, na aba Otimizar

### Corrigido
- Removidos insights que iam contra o desempenho: “Docker parado” e “apps parados” sugeriam iniciar serviços (o que consome mais recursos) e ocupavam o topo da lista; a análise de apps também era a parte mais lenta do cálculo (de ~6 s para ~2 s com `du` e consultas em paralelo)

### Alterado
- `package.json` na versão 1.7.0

## [1.6.0] - 2026-12-13

### Adicionado
- Card **Insights inteligentes** no Dashboard: recomendações priorizadas por severidade a partir de regras locais (sem IA externa, funciona offline) sobre memória (disponível, maior processo, swap, zumbis), carga da CPU, disco, Docker recuperável/parado, cache do usuário, journal e apps/unidades parados — cada insight com atalho para a aba de ação
- `GET /api/insights` (cache de 55s no servidor; `?force=1` recalcula) atualizado ao abrir a página, a cada 60s e pelo botão Atualizar
- `package.json` na versão 1.6.0

## [1.5.0] - 2026-12-13

### Adicionado
- Aba Otimizar → Memória: processos do próprio usuário ganham botão **Encerrar** (SIGTERM com SIGKILL de reserva, confirmação individual; a linha sai da tabela e a RAM liberada é contabilizada). Processos de outros usuários exibem o selo “outro usuário” (encerrar exigiria sudo, informado na mensagem de erro)
- Ação `killPid` no backend com validações (PID válido, nunca o próprio ControlApps, RSS medido antes do sinal)

### Alterado
- `package.json` na versão 1.5.0

## [1.4.1] - 2026-12-13

### Alterado
- Aba Otimizar não analisa mais automaticamente ao ser aberta: o scan (memória/disco, ~50s) só roda ao clicar em **Analisar agora**; ao abrir, a aba exibe apenas o aviso “Nada analisado ainda”
- `package.json` na versão 1.4.1

## [1.4.0] - 2026-12-13

### Alterado
- Aba Otimizar: cada categoria, cache, arquivo grande e cópia duplicada agora tem **botão próprio** (“Limpar”/“Excluir”) com confirmação individual, substituindo a seleção em lote por checkboxes; o item some da lista na hora e os totais (“Liberável” e do grupo) são atualizados sem reanalisar tudo. Nos grupos de duplicados, a cópia mantida é sinalizada com o badge “Manter”
- `package.json` na versão 1.4.0

## [1.3.0] - 2026-12-13

### Adicionado
- Aba **Otimizar**: análise de memória e disco com limpeza selecionada e confirmada (`GET /api/optimize/scan`, `POST /api/optimize/run`)
  - Memória: disponível/cache/buffers/swap, top processos por RSS, contagem de zumbis e “Liberar cache do sistema” (sync + drop_caches; exige sudo)
  - Disco: cache do usuário (`~/.cache` por subdiretório), cache do npm, temporários antigos (`/tmp`, `/var/tmp`), imagens/volumes/cache de build do Docker (prune) e journal do usuário (vacuum para 200 MB)
  - Arquivos grandes (≥100 MB) e duplicados por hash (≥1 MB; grupos com economia estimada, 1ª cópia mantida)
  - Journal do sistema e cache do dnf aparecem como informativos, com o comando sudo sugerido
- Atalhos de teclado e aba na URL agora cobrem `1`–`6` / `#optimize`
- `package.json` na versão 1.3.0

### Segurança
- Limpeza restrita a `$HOME`, `/tmp` e `/var/tmp` (paths resolvidos e validados; symlinks recusados); nada é apagado sem seleção + confirmação na UI

## [1.2.2] - 2026-12-13

### Corrigido
- Aba Docker com o daemon parado não dispara mais o banner de erro/offline: exibe estado neutro (“Docker não está rodando no momento”) com a dica `sudo systemctl start docker` e tenta de novo automaticamente a cada 12s após a primeira abertura da aba — assim que o daemon sobe, os containers aparecem sem recarregar a página

### Alterado
- `package.json` na versão 1.2.2

## [1.2.1] - 2026-12-13

### Corrigido
- Atribuição de porta: um app Docker não é mais marcado como rodando só porque outra aplicação escuta na sua porta configurada (ex.: um app aparecia rodando na porta configurada, ocupada por outro app, e o “Parar” não surtia efeito). Portas publicadas são atribuídas pelo `com.docker.compose.project.working_dir` do container; containers do próprio app são reconhecidos mesmo com o `docker-proxy` rodando como root
- Processos com interpretador em caminho absoluto (`/usr/bin/python3`) ou de unidades systemd passam a ser reconhecidos como “rodando”: o casamento considera o prefixo de caminho do binário e a unidade do cgroup (`*.service` do diretório do app, ex.: `minha-unidade.service`)
- Apps gerenciados via `systemctl` não disparam instalação de dependências nem badge falso de “dependências não instaladas”

### Alterado
- `apps.json` pode apontar porta/URL, unidade systemd e comandos `start`/`stop` por app (incl. `systemctl --user start/stop` quando o serviço é do usuário)
- `package.json` na versão 1.2.1

## [1.2.0] - 2026-12-13

### Adicionado
- Aba **Apps**: lista e controla os aplicativos do diretório de projetos (`~/projects` por padrão, configurável em `apps.json`) — iniciar, parar, reiniciar e abrir pela URL (`GET /api/apps`, `POST /api/apps-control`)
- Detecção automática por diretório: Node.js (`npm`/`pnpm run start|dev`), Python (entrypoint/venv), Docker Compose, scripts (`iniciar.sh`/`start.sh`/…) e sites estáticos; subprojetos iniciáveis também aparecem (ex.: `projeto-pai/subprojeto`)
- Status em tempo real por processo (`/proc`, cwd/comando), porta escutando (dono via inode) e `docker compose ps`; pids/hosts compartilhados são atribuídos ao app mais específico (evita falso “rodando” no projeto pai)
- **Iniciar instala dependências que faltam**: `npm install`/`pnpm install` quando não há `node_modules`; `python3 -m venv` + `pip install -r requirements.txt` quando não há venv (a saída vai para `.run/logs/`)
- **Parar encerra a árvore de processos**: todos os dependentes/workers do app (SIGTERM, com SIGKILL de reserva) e grupos de processos criados pelo app; `docker compose down` quando aplicável
- Badge “dependências não instaladas” e busca por nome/porta/caminho na aba Apps
- UX: filtros Todos/Rodando/Parados com ordenação (rodando primeiro), botão “copiar URL”, atalho `/` focando a busca da aba ativa e animações leves via CSS (entrada escalonada de cartões, pulso de status, barras listradas animadas, transição entre abas) — tudo com `transform`/`opacity` e respeitando `prefers-reduced-motion`
- Config `apps.json` (`dir`, `exclude`, `apps` com `label`/`url`/`porta`/`start`/`stop`/`enabled`)

### Alterado
- Atalhos de teclado e aba na URL agora cobrem `1`–`5` / `#apps`
- `package.json` na versão 1.2.0

### Corrigido
- `stopApp` referenciava `all` sem parâmetro (ReferenceError ao parar qualquer app)

## [1.1.0] - 2026-12-12

### Adicionado
- Aba Docker: listar containers (`docker ps -a`) e iniciar/parar/reiniciar, com confirmação (`GET /api/docker`, `POST /api/docker-control`)
- Mini-gráfico de histórico de CPU e memória no Dashboard (~24 amostras, canvas puro)
- Barra de ferramentas: pausar/retomar atualização automática, atualizar agora, última atualização e status Ao vivo/Offline em texto
- Banner de erro com "Tentar novamente"; falhas transitórias não apagam dados já exibidos
- Atalhos de teclado: `1`–`4` (abas), `/` (buscar), `R` (atualizar), `P` (pausar); setas/Home/End no tablist; aba ativa refletida na URL (`#dashboard`, `#services`, `#docker`, `#hardware`)
- Busca de serviços com botão limpar, contador de itens e opção de mostrar itens não-web (banco, DNS, impressão)
- `package.json` (`npm start`) e unidade systemd `--user` opcional (`controlapps.service`)

### Alterado
- Servidor escuta em `127.0.0.1:5555` por padrão; host/porta configuráveis via `CONTROLAPPS_HOST`/`CONTROLAPPS_PORT`
- Font Awesome vendorizado em `public/vendor/` e fonte do sistema no lugar do Google Fonts — nenhum recurso externo (funciona offline)
- Hardware carregado sob demanda, só na primeira abertura da aba
- Botão "Reiniciar" de processo em porta renomeado para "Encerrar" (o endpoint só finaliza o processo, não religa)
- Rótulos em português ("Núcleos da CPU", "Carga média") e memória exibida em GB quando aplicável

### Corrigido / Segurança
- Path traversal no servidor estático: caminhos resolvidos são confinados a `public/` (403 fora dele)
- Ações destrutivas exigem confirmação (modal acessível) também para parar/reiniciar systemd e containers; botões mostram estado ocupado e erros de rede viram toast
- Lista de serviços não é redesenhada quando os dados não mudam; nenhum payload novo é buscado com a aba oculta ou com a atualização pausada

## [1.0.0] - 2026-09-17

### Adicionado
- Servidor Node.js HTTP puro na porta 5555
- Aba Dashboard com métricas de sistema
  - CPU (uso, modelo, cores, load average)
  - Memória (RAM e swap com barras de progresso)
  - Disco (espaço e inodes)
  - Rede (tráfego total TX/RX)
- Aba Serviços
  - Lista portas com processos (uvicorn, python3, etc)
  - Filtragem por nome/porta
  - Botão Matar Processo (kill -9)
  - Botão Reiniciar processo
  - Controle de serviços systemd (iniciar/parar/reiniciar)
- Aba Hardware
  - Sistema (fabricante, produto, família)
  - BIOS (fabricante, versão, data)
  - Placa-mãe (modelo, versão)
  - CPU (detalhes, arquitetura, flags)
  - GPU, Áudio, Rede PCI
  - Armazenamento (discos via lsblk)
  - Memória RAM (slots, tipo, velocidade)
  - Bateria e Temperatura
  - Chipset
- Interfaces de rede detalhadas (IP, MAC, RX/TX, pacotes, erros, drop)
- Ícones SVG inline (sem dependência externa)
- Atualização automática dos dados

### Corrigido
- JSON inválido no script de hardware (mem_dimms com valor quebrado)
- Referências a elementos HTML removidos (netRx/netTx)
- Detecção de interface de rede via `/sys/class/net/`
- Validação de dados com fallback para valores padrão

### Técnico
- Backend: Node.js puro (http, child_process)
- Frontend: HTML/CSS/JS vanilla
- Scripts: Bash para coleta de dados
- Porta: 5555
