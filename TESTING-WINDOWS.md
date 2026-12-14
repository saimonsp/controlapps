# Teste no Windows — guia para voluntários 🪟

Obrigado por testar o ControlApps no Windows! Este guia leva ~10 minutos e **não
precisa de administrador**. Ao final, reporte o resultado no issue de acompanhamento
(está fixado na aba Issues do repositório) ou abra um novo issue com o modelo
**“Teste no Windows”**.

> Sem token, sem senha, sem conta: é só baixar, testar e reportar.

## 1. Pré-requisito: Node.js ≥ 18

1. Baixe o instalador **LTS** em https://nodejs.org (ou rode, se tiver winget:
   `winget install OpenJS.NodeJS.LTS`).
2. Feche e reabra o PowerShell/Prompt e confira:

   ```powershell
   node --version
   ```

   Esperado: `v18.x`, `v20.x`, `v22.x` ou maior.

## 2. Baixar o projeto

Opção A — Git (se tiver o Git instalado):

```powershell
git clone https://github.com/saimonsp/controlapps.git
cd controlapps
```

Opção B — ZIP: no GitHub, botão verde **Code → Download ZIP**, extraia e abra a pasta.

## 3. Teste automático (1 comando)

```powershell
npm test
```

Esperado no final:

```text
platform smoke OK (win32/windows): parsers + /api/os + /api/system + /api/insights + token/rate-limit/log
```

Se der erro, copie **toda** a saída do terminal para o reporte (passo 7).

## 4. Subir a aplicação

```powershell
npm start
```

ou duplo clique em `scripts\windows\start-controlapps.bat`.

Esperado no terminal: `ControlApps rodando em http://127.0.0.1:5555`.
Abra **http://127.0.0.1:5555** no navegador e **mantenha a janela aberta** durante o teste.
Para encerrar depois: `Ctrl+C` na janela.

## 5. Checklist por aba (marque passou/falhou em cada item)

- [ ] **Dashboard**: nome do Windows no topo, CPU/memória/disco/rede com valores
      (nada zerado sem motivo), gráfico de histórico formando linha após ~15s,
      insights com score e botões.
- [ ] **Insights → destino filtrado**: clique num botão de insight (ex.: cache) e
      confira se cai na aba certa já filtrando/destacando aquilo.
- [ ] **Serviços**: portas listadas com nome/PID reais (nada de “unknown” nas
      portas conhecidas) e selos **Usuário/Sistema**; busque por uma porta aberta
      (ex.: a do próprio ControlApps, `5555`).
- [ ] **Serviços → ação segura**: abra o **Bloco de Notas**, anote o PID dele na
      aba Serviços (filtrando por `notepad`) e use **Matar** — ele deve fechar.
      (É um teste seu, no seu processo; pode reabrir o bloco depois.)
- [ ] **Hardware**: ficha do PC preenchida (fabricante/modelo/CPU/RAM/discos) em
      vez de tudo `N/A`.
- [ ] **Apps**: crie uma pasta `projects\app-teste` dentro da sua pasta de
      projetos com um `main.py` simples servindo uma porta, volte à aba Apps,
      **Iniciar**, abra a URL do app, depois **Parar**.
- [ ] **Otimizar**: clique **Analisar agora**, confira memória/processos e uma
      categoria de cache. **Não precisa limpar nada** — só analisar e cancelar
      qualquer confirmação.
- [ ] **Docker** (só se tiver Docker Desktop): containers listados; sem Docker,
      a aba deve explicar como subir, sem travar a página.
- [ ] **Tema claro/escuro**: botão no canto superior direito alterna e mantém
      após recarregar (F5).
- [ ] **Exportar CSV**: botão na toolbar baixa um `.csv` que abre no Excel/LibreOffice.
- [ ] **Carregamento**: troque de aba devagar e repare no loader de
      “computador sendo escaneado” (e nas engrenagens ao clicar em ações).

## 6. O que **não** precisa testar

Token, terminal web e multi-servidor são recursos avançados/opcionais (o terminal
vem desligado de fábrica) — pode ignorar.

## 7. Como reportar (2 minutos)

No issue de acompanhamento, cole o modelo abaixo preenchido (uma cópia por máquina):

```text
Ambiente: Windows __ (ex.: 11 Pro 23H2, build 22631) · PC/notebook: __
Node: saída do `node --version`: __
npm test: passou / falhou (colar a última linha ou o erro completo)
Instalação: git clone / ZIP
Checklist: Dashboard [OK/Falhou] · Serviços [ ] · Hardware [ ] · Apps [ ] · Otimizar [ ] · Docker [ ] · Tema [ ] · CSV [ ]
Erros/prints: (colar prints das telas com problema, se houver)
Observações: __
```

Erros de qualquer tipo valem o reporte — inclusive “a porta X apareceu como
desconhecida” ou “o nome do serviço veio estranho”. Print ajuda muito.
