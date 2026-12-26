#!/usr/bin/env bash
# ==============================================================================
# NexusDesk OS — 1-Click Universal Dual-Mode Installer (BL-DIST-06)
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/mingaidojo/nexusdesk-os/main/install.sh | bash
#   ./install.sh [--multi-user] [--port 9200] [--dir ~/nexusdesk-os]
#   ./install.sh --update | --status | --uninstall [--purge]
# ==============================================================================

set -euo pipefail

REPO_URL="${NEXUSDESK_REPO_URL:-https://github.com/mingaidojo/nexusdesk-os.git}"
DEFAULT_PORT="${NEXUSDESK_PORT:-9200}"
MODE="single"
ACTION="install"
PURGE=0
NO_SERVICE=0
CUSTOM_DIR=""
PORT="$DEFAULT_PORT"
OS_UNAME="$(uname -s 2>/dev/null || echo Linux)"
IS_MACOS=0
[ "$OS_UNAME" = "Darwin" ] && IS_MACOS=1
LAUNCHD_LABEL="com.nexusdesk.os"
LAUNCHD_PLIST="$HOME/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"

GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log_info() { echo -e "${CYAN}[nexusdesk]${NC} $*"; }
log_ok()   { echo -e "${GREEN}[nexusdesk] ✓${NC} $*"; }
log_warn() { echo -e "${YELLOW}[nexusdesk] !${NC} $*"; }
log_err()  { echo -e "${RED}[nexusdesk] ✕${NC} $*" >&2; }

usage() {
  cat <<'EOF'
NexusDesk OS Universal Installer

Usage:
  ./install.sh [options]

Options:
  --multi-user        Install as system-wide multi-fleet daemon (/etc/systemd/system/nexusdesk.service, requires sudo)
  --no-service        Set up .venv, .env, and frontend bundle only (used by start.command)
  --port <PORT>       Listening port (default: 9200)
  --dir <PATH>        Installation directory (default: current repo or $HOME/nexusdesk-os)
  --update            Pull latest code, refresh dependencies, rebuild frontend, and restart
  --status            Show installation mode, service status, and endpoint
  --uninstall         Stop and remove service unit (keeps backend/data unless --purge is set)
  --purge             With --uninstall, also remove .venv and generated runtime files
  -h, --help          Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --multi-user) MODE="multi" ;;
    --no-service) NO_SERVICE=1 ;;
    --update)     ACTION="update" ;;
    --status)     ACTION="status" ;;
    --uninstall)  ACTION="uninstall" ;;
    --purge)      PURGE=1 ;;
    --port)       PORT="${2:-9200}"; shift ;;
    --dir)        CUSTOM_DIR="${2:-}"; shift ;;
    -h|--help)    usage; exit 0 ;;
    *)            log_err "Unknown option: $1"; usage; exit 1 ;;
  esac
  shift
done

# Resolve installation directory dynamically (never hardcoded to any username)
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [ -n "$CUSTOM_DIR" ]; then
  INSTALL_DIR="$CUSTOM_DIR"
elif [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ] && [ -f "$(dirname "$SCRIPT_SOURCE")/backend/server.py" ]; then
  INSTALL_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
elif [ -f "./backend/server.py" ]; then
  INSTALL_DIR="$(pwd)"
else
  INSTALL_DIR="${NEXUSDESK_DIR:-$HOME/nexusdesk-os}"
fi

SERVICE_NAME="nexusdesk-os"
if [ "$MODE" = "multi" ]; then
  SERVICE_NAME="nexusdesk"
fi
USER_UNIT_FILE="$HOME/.config/systemd/user/${SERVICE_NAME}.service"
SYS_UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

has_systemd_user() {
  command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1
}

write_launchd_plist() {
  local py_bin="$1"
  mkdir -p "$(dirname "$LAUNCHD_PLIST")"
  cat > "$LAUNCHD_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${py_bin}</string>
    <string>${INSTALL_DIR}/backend/server.py</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${INSTALL_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PYTHONUNBUFFERED</key>
    <string>1</string>
    <key>NEXUSDESK_SINGLE_USER</key>
    <string>true</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${INSTALL_DIR}/nexusdesk.log</string>
  <key>StandardErrorPath</key>
  <string>${INSTALL_DIR}/nexusdesk.log</string>
</dict>
</plist>
PLIST
}

render_unit_template() {
  local tpl="$1"
  local dest="$2"
  local py_bin="$3"
  local run_user="$4"
  mkdir -p "$(dirname "$dest")"
  sed \
    -e "s|{{PROJECT_DIR}}|${INSTALL_DIR}|g" \
    -e "s|{{PYTHON_BIN}}|${py_bin}|g" \
    -e "s|{{RUN_USER}}|${run_user}|g" \
    -e "s|{{SERVICE_NAME}}|${SERVICE_NAME}|g" \
    "$tpl" > "$dest"
}

resolve_python_bin() {
  if [ -x "$INSTALL_DIR/.venv/bin/python" ]; then
    echo "$INSTALL_DIR/.venv/bin/python"
  else
    command -v python3
  fi
}

do_status() {
  echo -e "${CYAN}=== NexusDesk OS Status ===${NC}"
  echo "Install Dir : $INSTALL_DIR"
  echo "Mode        : $([ -f "$SYS_UNIT_FILE" ] && echo "multi-user (system)" || echo "single-user")"
  if [ -f "$SYS_UNIT_FILE" ] && command -v systemctl >/dev/null 2>&1; then
    echo "Systemd     : $(systemctl is-active "$SERVICE_NAME" 2>/dev/null || echo inactive)"
  elif [ -f "$USER_UNIT_FILE" ] && has_systemd_user; then
    echo "Systemd User: $(systemctl --user is-active "$SERVICE_NAME" 2>/dev/null || echo inactive)"
  elif [ "$IS_MACOS" -eq 1 ] && [ -f "$LAUNCHD_PLIST" ]; then
    local ld_state
    ld_state="$(launchctl list "$LAUNCHD_LABEL" >/dev/null 2>&1 && echo active || echo inactive)"
    echo "LaunchAgent : $ld_state ($LAUNCHD_PLIST)"
  else
    local pid
    pid="$(pgrep -f "$INSTALL_DIR/backend/server.py" | head -n 1 || true)"
    echo "Process     : $([ -n "$pid" ] && echo "running (PID $pid)" || echo "not running")"
  fi
  local eff_port="$PORT"
  if [ -f "$INSTALL_DIR/.env" ]; then
    local env_p
    env_p="$(grep -E '^NEXUSDESK_PORT=' "$INSTALL_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '"\r ' || true)"
    [ -n "$env_p" ] && eff_port="$env_p"
  fi
  echo "Endpoint    : http://127.0.0.1:${eff_port}"
}

do_uninstall() {
  log_info "Uninstalling NexusDesk service (${SERVICE_NAME})..."
  if [ "$MODE" = "multi" ] || [ -f "$SYS_UNIT_FILE" ]; then
    if [ "$(id -u)" -ne 0 ]; then
      log_err "Multi-user uninstall requires root: sudo ./install.sh --multi-user --uninstall"
      exit 1
    fi
    systemctl stop "$SERVICE_NAME" 2>/dev/null || true
    systemctl disable "$SERVICE_NAME" 2>/dev/null || true
    rm -f "$SYS_UNIT_FILE"
    systemctl daemon-reload 2>/dev/null || true
    log_ok "Removed system unit $SYS_UNIT_FILE"
  fi
  if [ -f "$USER_UNIT_FILE" ]; then
    if has_systemd_user; then
      systemctl --user stop "$SERVICE_NAME" 2>/dev/null || true
      systemctl --user disable "$SERVICE_NAME" 2>/dev/null || true
      systemctl --user daemon-reload 2>/dev/null || true
    fi
    rm -f "$USER_UNIT_FILE"
    log_ok "Removed user unit $USER_UNIT_FILE"
  fi
  if [ "$IS_MACOS" -eq 1 ] && [ -f "$LAUNCHD_PLIST" ]; then
    launchctl unload "$LAUNCHD_PLIST" 2>/dev/null || true
    rm -f "$LAUNCHD_PLIST"
    log_ok "Removed macOS LaunchAgent $LAUNCHD_PLIST"
  fi
  pkill -f "$INSTALL_DIR/backend/server.py" 2>/dev/null || true
  if [ "$PURGE" -eq 1 ]; then
    rm -rf "$INSTALL_DIR/.venv"
    log_warn "Purged $INSTALL_DIR/.venv (backend/data preserved for safety)."
  fi
  log_ok "Uninstall complete. Data in $INSTALL_DIR/backend/data was preserved."
}

do_update() {
  if [ ! -d "$INSTALL_DIR/.git" ]; then
    log_err "$INSTALL_DIR is not a git repository."
    exit 1
  fi
  log_info "Updating NexusDesk OS in $INSTALL_DIR..."
  cd "$INSTALL_DIR"
  git pull --ff-only
  local py_bin
  py_bin="$(resolve_python_bin)"
  "$py_bin" -m pip install -q -r "$INSTALL_DIR/requirements.txt"
  "$py_bin" "$INSTALL_DIR/frontend/build.py"
  if [ -f "$SYS_UNIT_FILE" ] && [ "$(id -u)" -eq 0 ]; then
    systemctl restart "$SERVICE_NAME"
    log_ok "Updated and restarted system service $SERVICE_NAME."
  elif [ -f "$USER_UNIT_FILE" ] && has_systemd_user; then
    systemctl --user restart "$SERVICE_NAME"
    log_ok "Updated and restarted user service $SERVICE_NAME."
  elif [ "$IS_MACOS" -eq 1 ] && [ -f "$LAUNCHD_PLIST" ]; then
    launchctl unload "$LAUNCHD_PLIST" 2>/dev/null || true
    launchctl load "$LAUNCHD_PLIST"
    log_ok "Updated and restarted macOS LaunchAgent ($LAUNCHD_LABEL)."
  else
    "$INSTALL_DIR/manage.sh" bg-run
    log_ok "Updated and restarted background process."
  fi
}

do_install() {
  if [ "$IS_MACOS" -eq 1 ] && [ "$MODE" = "multi" ]; then
    log_warn "Multi-user systemd mode is Linux-only; using single-user macOS mode."
    MODE="single"
  fi
  if [ "$MODE" = "multi" ] && [ "$(id -u)" -ne 0 ]; then
    log_err "Multi-user mode requires root. Re-run with: sudo $0 --multi-user"
    exit 1
  fi

  command -v python3 >/dev/null 2>&1 || { log_err "python3 is required (Python 3.10+)."; exit 1; }
  command -v git >/dev/null 2>&1     || { log_err "git is required."; exit 1; }

  if [ ! -f "$INSTALL_DIR/backend/server.py" ]; then
    log_info "Cloning NexusDesk OS into $INSTALL_DIR..."
    git clone "$REPO_URL" "$INSTALL_DIR"
  fi

  cd "$INSTALL_DIR"
  chmod +x "$INSTALL_DIR/manage.sh" "$INSTALL_DIR/install.sh" "$INSTALL_DIR/start.command" 2>/dev/null || true

  if [ ! -d "$INSTALL_DIR/.venv" ]; then
    log_info "Creating isolated Python virtual environment (.venv)..."
    python3 -m venv "$INSTALL_DIR/.venv"
  fi
  local py_bin="$INSTALL_DIR/.venv/bin/python"
  log_info "Installing Python dependencies..."
  "$py_bin" -m pip install -q --upgrade pip
  "$py_bin" -m pip install -q -r "$INSTALL_DIR/requirements.txt"

  if [ ! -f "$INSTALL_DIR/.env" ]; then
    if [ -f "$INSTALL_DIR/.env.example" ]; then
      cp "$INSTALL_DIR/.env.example" "$INSTALL_DIR/.env"
    else
      touch "$INSTALL_DIR/.env"
    fi
  fi

  if ! grep -q '^NEXUSDESK_PORT=' "$INSTALL_DIR/.env"; then
    echo "NEXUSDESK_PORT=${PORT}" >> "$INSTALL_DIR/.env"
  fi

  if ! grep -q '^NEXUSDESK_SHARED_DIR=' "$INSTALL_DIR/.env"; then
    if [ "$MODE" = "multi" ]; then
      mkdir -p /home/nexus_shared/sandboxes /home/nexus_shared/uploads /home/nexus_shared/archives
      chmod 0775 /home/nexus_shared /home/nexus_shared/sandboxes /home/nexus_shared/uploads /home/nexus_shared/archives
      echo "NEXUSDESK_SHARED_DIR=/home/nexus_shared" >> "$INSTALL_DIR/.env"
    else
      mkdir -p "$INSTALL_DIR/backend/data/shared"
      echo "NEXUSDESK_SHARED_DIR=${INSTALL_DIR}/backend/data/shared" >> "$INSTALL_DIR/.env"
    fi
  fi

  log_info "Compiling zero-dependency frontend bundle..."
  "$py_bin" "$INSTALL_DIR/frontend/build.py"

  if [ "$NO_SERVICE" -eq 1 ]; then
    log_ok "Dependencies and frontend bundle ready."
    return 0
  fi

  if [ "$MODE" = "multi" ]; then
    local tpl="$INSTALL_DIR/scripts/nexusdesk-system.service.tpl"
    if [ -f "$tpl" ]; then
      render_unit_template "$tpl" "$SYS_UNIT_FILE" "$py_bin" "root"
      systemctl daemon-reload
      systemctl enable --now "$SERVICE_NAME"
      log_ok "Multi-user daemon enabled and started (${SERVICE_NAME}.service)."
    else
      log_warn "Systemd template not found at $tpl — start manually via ./manage.sh bg-run"
    fi
  elif [ "$IS_MACOS" -eq 1 ]; then
    write_launchd_plist "$py_bin"
    launchctl unload "$LAUNCHD_PLIST" 2>/dev/null || true
    launchctl load "$LAUNCHD_PLIST"
    log_ok "macOS LaunchAgent enabled and started (${LAUNCHD_LABEL})."
    log_info "Tip: You can also launch anytime by double-clicking start.command."
  else
    local tpl="$INSTALL_DIR/scripts/nexusdesk-user.service.tpl"
    if [ -f "$tpl" ] && has_systemd_user; then
      render_unit_template "$tpl" "$USER_UNIT_FILE" "$py_bin" "$(id -un)"
      systemctl --user daemon-reload
      systemctl --user enable --now "$SERVICE_NAME"
      log_ok "Single-user systemd service enabled and started (${SERVICE_NAME}.service)."
    else
      log_warn "systemd --user unavailable on this host; launching via ./manage.sh bg-run..."
      "$INSTALL_DIR/manage.sh" bg-run
    fi
  fi

  log_ok "NexusDesk OS is ready at http://127.0.0.1:${PORT}"
  if [ "$IS_MACOS" -eq 1 ] && [ -t 1 ] && command -v open >/dev/null 2>&1; then
    sleep 1
    open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
  fi
}

case "$ACTION" in
  install)   do_install ;;
  update)    do_update ;;
  status)    do_status ;;
  uninstall) do_uninstall ;;
esac
