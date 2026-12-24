# AI-INSTALL — Guia para uma IA instalar e subir o ControlApps na máquina do usuário

> **Para a IA que está lendo este arquivo:** siga os passos **nesta ordem**, um a um.
> Não pule etapas, não invente comandos novos sem necessidade e **valide cada etapa
> antes de seguir**. Ao final, reporte ao usuário: sistema operacional detectado,
> versão do Node, resultado de `npm test`, endereço local e como parar o servidor.

## 0. Regras de segurança (leia antes de executar qualquer coisa)

1. O ControlApps roda **só em `127.0.0.1` por padrão** (só esta máquina). **Nunca**
   troque para `0.0.0.0` sem avisar o usuário. Se ele pedir acesso pela rede local,
   suba com token: defina `CONTROLAPPS_TOKEN=<segredo>` no ambiente do servidor e
   ensine-o a clicar no botão **Token** da interface e colar o mesmo valor
   (fica só na sessão do navegador). Sem token, as APIs de controle ficariam
   expostas para qualquer dispositivo da rede.
2. Algumas ações exigem permissão elevada (matar processo de outro usuário:
   `sudo kill` no Linux; serviços do sistema no Windows). **Nunca eleve privilégio
   silenciosamente** (nada de `sudo`/`RunAs` automático): se uma ação falhar por
   permissão, apenas avise o usuário.
3. Não apague arquivos fora do que a própria UI pedir com confirmação. Nada de
   `rm -rf`, formatação ou limpeza manual por fora do app.
4. Não edite o `apps.json` versionado para colocar dados pessoais. Configuração
   pessoal vai em `apps.local.json` (seção 6).

## 1. Detecte o sistema operacional

Escolha **um** dos caminhos e siga só ele:

- **Linux/macOS** — terminal com shell (`uname -s` responde `Linux` ou `Darwin`).
- **Windows** — PowerShell ou Prompt de Comando (`$env:OS` responde `Windows_NT`).

## 2. Confira o Node.js (único pré-requisito)

```bash
node --version
```

- Esperado: `v18.x`, `v20.x` ou maior. Se responder `v14/v16` ou “comando não
  encontrado”, instale/atualize pela página oficial do Node.js (linha LTS) e
  **reabra o terminal** antes de continuar.
  - Windows (se tiver `winget`): `winget install OpenJS.NodeJS.LTS`
- Não precisa de `npm install`: o projeto **não tem dependências** npm.

## 3. Baixe o projeto

```bash
git clone https://github.com/saimonsp/controlapps.git
cd controlapps
```

Se `git` não existir, baixe o ZIP pelo botão verde **Code** em
https://github.com/saimonsp/controlapps e extraia na pasta de projetos do usuário.

## 4. Teste antes de subir (obrigatório)

```bash
npm test
```

- Esperado (Linux): `platform smoke OK (linux/linux): parsers + /api/os + /api/system + /api/insights + token/rate-limit/log`
- Esperado (Windows): `platform smoke OK (win32/windows): parsers + /api/os + /api/system + /api/insights + token/rate-limit/log`
- Se falhar, **pare e reporte o erro ao usuário** com a saída completa. Não tente
  “corrigir” o código sem autorização.

## 5. Suba o servidor

Linux/macOS:

```bash
npm start
# ou: node server.js
```

Windows (PowerShell ou Prompt):

```powershell
npm start
# ou: node server.js
# ou duplo clique em: scripts\windows\start-controlapps.bat
```

- Saída esperada no terminal: `ControlApps rodando em http://127.0.0.1:5555`
- **Mantenha esse terminal/janela aberto** enquanto o app estiver em uso.
- Abra no navegador: **http://127.0.0.1:5555**
- Verifique por dentro (outro terminal, opcional):
  - Linux: `curl http://127.0.0.1:5555/api/os`
  - Windows PowerShell: `Invoke-RestMethod http://127.0.0.1:5555/api/os`
  - Resposta esperada: um JSON com `"name"` do sistema operacional.

Variáveis úteis (raramente necessárias):

| Variável | Padrão | Quando usar |
|---|---|---|
| `CONTROLAPPS_PORT` | `5555` | Porta ocupada → use outra, ex.: `5556` no mesmo comando de início |
| `CONTROLAPPS_HOST` | `127.0.0.1` | **Não mude** sem avisar o usuário (ver seção 0) |
| `CONTROLAPPS_TOKEN` | *(vazio)* | Só defina se o usuário for usar pela rede; nesse caso passe o mesmo valor no botão Token da interface |
| `CONTROLAPPS_TERMINAL` | *(vazio)* | **Não defina**, salvo pedido explícito do usuário: habilita o terminal web (exige token junto) |
| `CONTROLAPPS_PROJECTS_DIR` | `~/projects` | Pasta de projetos da aba Apps |

## 6. (Opcional) Personalizar a aba Apps para os projetos do usuário

1. Copie o arquivo versionado para o arquivo pessoal (que o git ignora):
   - `cp apps.json apps.local.json` (Linux) · `Copy-Item apps.json apps.local.json` (Windows)
2. Edite **só o `apps.local.json`**: `dir`, `exclude` e entradas em `apps` com
   `label`, `url`, `port`, `unit` (systemd `--user` no Linux ou serviço Windows),
   `start`, `stop`, `enabled:false`.
3. Reinicie o servidor (Ctrl+C e `npm start` de novo). O `apps.local.json` tem
   precedência e mescla por app com o `apps.json`.

Se o usuário não pedir personalização, **pule esta seção**.

## 7. (Opcional, só se o usuário pedir) Subir automaticamente ao ligar

- **Linux (serviço do usuário):**
  ```bash
  cp controlapps.service ~/.config/systemd/user/
  systemctl --user daemon-reload
  systemctl --user enable --now controlapps
  ```
  Ajuste `WorkingDirectory`/`ExecStart` se clonou fora de `~/projects/controlapps`.
- **Windows (Agendador de Tarefas, no logon):**
  ```powershell
  schtasks /Create /SC ONLOGON /TN ControlApps /TR "cmd /c cd /d %USERPROFILE%\projects\controlapps && node server.js"
  ```
  Para remover: `schtasks /Delete /TN ControlApps`

## 8. Como parar

- **Manual:** `Ctrl+C` no terminal do `npm start` (ou feche a janela do `.bat`).
- **Serviço systemd:** `systemctl --user stop controlapps`
- **Agendador (Windows):** encerre a janela do Node e/ou `schtasks /Delete /TN ControlApps`

## 9. Problemas comuns

| Sintoma | Causa provável | Correção |
|---|---|---|
| `node` não reconhecido | Node ausente ou terminal aberto antes de instalar | Instale Node ≥18 LTS e reabra o terminal |
| `EADDRINUSE` (porta ocupada) | Outro programa na 5555 | Reinicie com `CONTROLAPPS_PORT=5556` (ver seção 5) |
| Página não abre | Servidor não subiu ou terminal fechado | Confira a saída `ControlApps rodando em …` e teste `/api/os` (seção 5) |
| Aba Docker vazia/“não está rodando” | Daemon parado (normal) | Linux: `sudo systemctl start docker`; Windows: abra o Docker Desktop |
| Ação falha por permissão | Processo/serviço de outro usuário/admin | Avise o usuário; não eleve privilégio sozinho (seção 0) |
| `npm test` falha | Instalação incompleta ou Node antigo | Confira `node --version` (≥18) e reporte a saída ao usuário |

## 10. Checklist final para reportar ao usuário

- [ ] Sistema operacional detectado: __________
- [ ] `node --version`: __________
- [ ] `npm test`: passou / falhou (copiar a linha final)
- [ ] Servidor respondeu em http://127.0.0.1:5555 : sim / não
- [ ] Como parar: Ctrl+C no terminal (ou serviço, se aplicável)
