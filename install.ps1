<#
.SYNOPSIS
  NexusDesk OS — Windows 1-Click Installer & Launcher (BL-DIST-07 Phase 2)

.DESCRIPTION
  Sets up an isolated Python .venv, installs dependencies, initializes .env in
  single-user mode, builds frontend/dist, and optionally starts NexusDesk OS
  and opens the Web UI in your default browser.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Port 9200 -Update
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -NoStart
#>

param(
    [int]$Port = 9200,
    [switch]$Update,
    [switch]$NoStart,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

function Write-Info($msg) { Write-Host "[nexusdesk] $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "[nexusdesk] OK: $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "[nexusdesk] ! $msg" -ForegroundColor Yellow }
function Write-Err($msg)  { Write-Host "[nexusdesk] ERROR: $msg" -ForegroundColor Red }

$InstallDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $InstallDir

if (-not (Test-Path (Join-Path $InstallDir "backend\server.py"))) {
    Write-Err "backend\server.py not found in $InstallDir. Run this script from the NexusDesk repository root."
    exit 1
}

# Locate Python 3.10+
$PyLauncher = $null
if (Get-Command python -ErrorAction SilentlyContinue) {
    $PyLauncher = "python"
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    $PyLauncher = "py"
} else {
    Write-Err "Python 3.10+ is required. Download from https://www.python.org/downloads/windows/ and check 'Add Python to PATH'."
    exit 1
}

$PyVersionOk = & $PyLauncher -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Err "Python 3.10+ is required. Found: $(& $PyLauncher --version 2>&1)"
    exit 1
}
Write-Ok "Using Python: $(& $PyLauncher --version 2>&1)"

if ($Update) {
    if (Test-Path (Join-Path $InstallDir ".git")) {
        Write-Info "Pulling latest updates..."
        git pull --ff-only
    } else {
        Write-Warn "Not a git repository; skipping git pull."
    }
}

# Create virtual environment
$VenvDir = Join-Path $InstallDir ".venv"
$VenvPy = Join-Path $VenvDir "Scripts\python.exe"
if (-not (Test-Path $VenvPy)) {
    Write-Info "Creating isolated Python virtual environment (.venv)..."
    & $PyLauncher -m venv $VenvDir
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $VenvPy)) {
        Write-Err "Failed to create .venv."
        exit 1
    }
}

Write-Info "Installing Python dependencies..."
& $VenvPy -m pip install -q --upgrade pip
& $VenvPy -m pip install -q -r (Join-Path $InstallDir "requirements.txt")
if ($LASTEXITCODE -ne 0) {
    Write-Err "pip install failed."
    exit 1
}
Write-Ok "Dependencies installed."

# Initialize .env (never overwrite existing config)
$EnvFile = Join-Path $InstallDir ".env"
if (-not (Test-Path $EnvFile)) {
    $EnvExample = Join-Path $InstallDir ".env.example"
    if (Test-Path $EnvExample) {
        Copy-Item $EnvExample $EnvFile
    } else {
        New-Item -ItemType File -Path $EnvFile -Force | Out-Null
    }
    Write-Ok "Initialized .env"
}

$EnvContent = Get-Content $EnvFile -Raw -ErrorAction SilentlyContinue
if ($null -eq $EnvContent) { $EnvContent = "" }

if ($EnvContent -notmatch "(?m)^NEXUSDESK_PORT=") {
    Add-Content -Path $EnvFile -Value "`nNEXUSDESK_PORT=$Port"
} else {
    $match = [regex]::Match($EnvContent, "(?m)^NEXUSDESK_PORT=(\d+)")
    if ($match.Success) { $Port = [int]$match.Groups[1].Value }
}

if ($EnvContent -notmatch "(?m)^NEXUSDESK_SHARED_DIR=") {
    $SharedDir = Join-Path $InstallDir "backend\data\shared"
    New-Item -ItemType Directory -Path $SharedDir -Force | Out-Null
    Add-Content -Path $EnvFile -Value "NEXUSDESK_SHARED_DIR=$SharedDir"
}

if ($EnvContent -notmatch "(?m)^NEXUSDESK_SINGLE_USER=") {
    Add-Content -Path $EnvFile -Value "NEXUSDESK_SINGLE_USER=true"
}

# Build frontend bundle
Write-Info "Building static frontend bundle..."
& $VenvPy (Join-Path $InstallDir "frontend\build.py")
if ($LASTEXITCODE -ne 0) {
    Write-Err "Frontend build failed."
    exit 1
}
Write-Ok "Frontend bundle ready."

$Url = "http://127.0.0.1:$Port"
if ($NoStart) {
    Write-Ok "Setup complete! Launch anytime via start.bat or open $Url once running."
    exit 0
}

Write-Info "Starting NexusDesk OS at $Url ..."
$env:PYTHONUNBUFFERED = "1"
$env:PYTHONUTF8 = "1"
$env:NEXUSDESK_SINGLE_USER = "true"

if (-not $NoBrowser) {
    # Open default browser in background once the server begins responding
    Start-Job -ScriptBlock {
        param($TargetUrl)
        for ($i = 0; $i -lt 40; $i++) {
            try {
                $r = Invoke-WebRequest -Uri "$TargetUrl/api/version" -UseBasicParsing -TimeoutSec 2
                if ($r.StatusCode -eq 200) {
                    Start-Process $TargetUrl
                    return
                }
            } catch {
                Start-Sleep -Milliseconds 500
            }
        }
    } -ArgumentList $Url | Out-Null
}

Write-Ok "Press Ctrl+C in this window to stop NexusDesk OS."
& $VenvPy (Join-Path $InstallDir "backend\server.py")
