@echo off
title Lumare
setlocal

rem ─── Pre-flight: free ports from any zombie dev processes ────────────────
rem  Prior Lumare launches sometimes leak node.exe / python.exe / electron.exe
rem  that keep ports 3000 and 8000 bound. Electron's main.js watches ONLY port
rem  3000, so if Next falls back to 3001+ the window stays stuck on the
rem  loading splash. Clear anything holding our dev ports before we start.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ports = 3000,3001,3002,3003,3004,3005,8000;" ^
  "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort } | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue };" ^
  "Start-Sleep -Milliseconds 300"

rem ─── Launch Electron (which spawns uvicorn + next dev) ───────────────────
cd /d "%~dp0electron"
npx electron .

endlocal
