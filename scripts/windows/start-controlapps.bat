@echo off
rem ControlApps no Windows: inicia o servidor (Node.js >= 18 e' o unico pre-requisito).
rem Duplo-clique neste arquivo ou execute a partir do terminal. Ctrl+C encerra.
setlocal
cd /d "%~dp0..\.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js nao encontrado no PATH. Instale o Node.js ^>= 18 ^(https://nodejs.org^) e tente novamente.
  pause
  exit /b 1
)
if not defined CONTROLAPPS_HOST set "CONTROLAPPS_HOST=127.0.0.1"
if not defined CONTROLAPPS_PORT set "CONTROLAPPS_PORT=5555"
echo ControlApps em http://%CONTROLAPPS_HOST%:%CONTROLAPPS_PORT%  ^(Ctrl+C para encerrar^)
node server.js
endlocal
