@echo off
setlocal EnableDelayedExpansion
title NexusDesk OS

cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [nexusdesk] First-time setup detected. Running install.ps1...
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
    exit /b %ERRORLEVEL%
)

set "PORT=9200"
if exist ".env" (
    for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
        if /I "%%A"=="NEXUSDESK_PORT" set "PORT=%%B"
    )
)
set "PORT=%PORT: =%"
set "URL=http://127.0.0.1:%PORT%"
set "PYTHONUNBUFFERED=1"
set "PYTHONUTF8=1"
set "NEXUSDESK_SINGLE_USER=true"

echo [nexusdesk] Starting NexusDesk OS at %URL% ...
start "" /B powershell -NoProfile -Command "for ($i=0; $i -lt 40; $i++) { try { $r = Invoke-WebRequest -Uri '%URL%/api/version' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process '%URL%'; exit 0 } } catch { Start-Sleep -Milliseconds 500 } }"

".venv\Scripts\python.exe" "backend\server.py"
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [nexusdesk] Server exited with code %EXIT_CODE%.
    pause
)
exit /b %EXIT_CODE%
