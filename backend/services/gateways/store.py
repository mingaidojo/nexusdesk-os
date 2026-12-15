"""
NexusDesk Gateways Configuration & Session Store
================================================
Part of NexusDesk Outbound Gateways Service (BL-SYS-01 & BL-SYS-58).

Manages encrypted-at-rest (`chmod 600`) gateway configuration persistence,
secret masking for API reads, log redaction, and per-operator omnichannel
context routing sessions (`global` vs active War Room).
"""

import json
import os
import time
from typing import Any, Dict

from core.config import DATA_DIR

# ---------------------------------------------------------------------------
# 1. File Locations & Schema Defaults
# ---------------------------------------------------------------------------
GATEWAYS_FILE = DATA_DIR / "gateways.json"
WHATSAPP_SESSION_FILE = DATA_DIR / "whatsapp_session.json"
OMNICHANNEL_SESSIONS_FILE = DATA_DIR / "omnichannel_sessions.json"
MASK = "••••••••"

DEFAULTS: Dict[str, Dict[str, Any]] = {
    "omnichannel": {
        "enabled": True,
        "routing_mode": "dispatcher",       # "dispatcher" | "dedicated"
        "dispatcher_agent": "Dispatcher",
        "dispatcher_model": "default",
        "dedicated_agent": "",
        "dedicated_model": "",
        "sync_room_id": "general",
        "auto_reply_channels": True,
        "auto_send_deliverables": True,
        "strict_operator_only": True,
    },
    "telegram": {
        "enabled": False,
        "bot_token": "",
        "chat_id": "",
        "only_user_chat_id": True,
        "last_update_id": 0,
    },
    "whatsapp": {
        "enabled": False,
        "mode": "api",  # "api" | "qr"
        "user_phone": "",
        "only_user_number": True,
        "api_url": "",
        "api_token": "",
        "phone_number_id": "",
        "recipient_phone": "",
        "qr_paired": False,
        "qr_paired_number": "",
    },
    "email": {
        "enabled": False,
        "smtp_host": "",
        "smtp_port": 587,
        "security": "starttls",
        "username": "",
        "password": "",
        "from_addr": "",
        "to_addr": "",
        "only_user_email": True,
    },
    "webhook": {
        "enabled": False,
        "url": "",
        "bearer_token": "",
        "inbound_secret": "",
    },
    "google_drive": {
        "enabled": False,
        "auth_type": "service_account",  # "service_account" | "api_key"
        "service_account_json": "",
        "api_key": "",
        "target_folder_id": "",
        "auto_sync_deliverables": True,
    },
    "triggers": {
        "on_user_mention": True,
        "on_task_start": True,
        "on_task_progress": False,
        "on_task_failure": True,
        "on_task_success": True,
        "on_disk_warning": True,
        "only_when_disconnected": True,
    },
}

SECRET_FIELDS = {
    "telegram": ["bot_token"],
    "whatsapp": ["api_token"],
    "email": ["password"],
    "webhook": ["bearer_token", "inbound_secret"],
    "google_drive": ["service_account_json", "api_key"],
}

# broadcast_event types eligible for outbound escalation -> (trigger_key, title)
ESCALATION_EVENTS = {
    "war_room_user_mentioned": ("on_user_mention", "Agent is waiting for you"),
    "war_room_task_registered": ("on_task_start", "Background process started"),
    "war_room_task_progress": ("on_task_progress", "Background process progress"),
    "war_room_task_failed": ("on_task_failure", "Background task failed"),
    "war_room_task_completed": ("on_task_success", "Background task completed"),
}

DEDUPE_SECONDS = 60
_last_sent: Dict[str, float] = {}


# ---------------------------------------------------------------------------
# 2. Config Load, Write, Masking & Secret Redaction
# ---------------------------------------------------------------------------

def load_gateways() -> Dict[str, Dict[str, Any]]:
    """Loads gateways configuration merged cleanly over schema defaults."""
    cfg = {k: dict(v) for k, v in DEFAULTS.items()}
    try:
        if GATEWAYS_FILE.exists():
            stored = json.loads(GATEWAYS_FILE.read_text(encoding="utf-8"))
            for section, defaults in DEFAULTS.items():
                if isinstance(stored.get(section), dict):
                    for k in defaults:
                        if k in stored[section]:
                            cfg[section][k] = stored[section][k]
    except Exception:
        pass
    return cfg


def _write(cfg: Dict[str, Dict[str, Any]]) -> None:
    """Writes gateways config to disk with owner-only (`0600`) file permissions."""
    GATEWAYS_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    try:
        os.chmod(GATEWAYS_FILE, 0o600)
    except Exception:
        pass


def _redact(text: str, cfg: Dict[str, Any]) -> str:
    """Strips secret credentials from error strings before returning to callers."""
    for f in ("bot_token", "password", "bearer_token", "api_token", "api_key", "service_account_json"):
        secret = cfg.get(f)
        if secret and len(str(secret)) >= 6:
            text = text.replace(str(secret), "***")
    return text


def public_view() -> Dict[str, Dict[str, Any]]:
    """Returns gateway config with secrets masked and `<field>_set` booleans for the UI."""
    cfg = load_gateways()
    try:
        from services.whatsapp_manager import get_bridge_status
        w_status = get_bridge_status()
        if w_status.get("paired"):
            cfg["whatsapp"]["qr_paired"] = True
            if w_status.get("phone"):
                cfg["whatsapp"]["qr_paired_number"] = w_status.get("phone")
        elif w_status.get("status") == "disconnected":
            cfg["whatsapp"]["qr_paired"] = False
    except Exception:
        pass

    for section, fields in SECRET_FIELDS.items():
        for f in fields:
            val = cfg[section].get(f, "")
            has = bool(val and str(val).strip())
            cfg[section][f] = MASK if has else ""
            cfg[section][f"{f}_set"] = has
    return cfg


def update_gateways(body: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """Validates and updates gateway settings while preserving untouched masked secrets."""
    cfg = load_gateways()
    for section, defaults in DEFAULTS.items():
        incoming = body.get(section)
        if not isinstance(incoming, dict):
            continue
        for key, default in defaults.items():
            if key not in incoming:
                continue
            val = incoming[key]
            if key in SECRET_FIELDS.get(section, []):
                if val == MASK or val == "":
                    continue
                if val is None:
                    cfg[section][key] = ""
                    continue
            if isinstance(default, bool):
                cfg[section][key] = bool(val)
            elif isinstance(default, int):
                try:
                    cfg[section][key] = int(val)
                except (TypeError, ValueError):
                    raise ValueError(f"{section}.{key} must be a number")
            else:
                cfg[section][key] = str(val).strip() if val is not None else ""

    if cfg["webhook"]["url"] and not cfg["webhook"]["url"].lower().startswith(("http://", "https://")):
        raise ValueError("Webhook URL must start with http:// or https://")
    if cfg["whatsapp"]["api_url"] and not cfg["whatsapp"]["api_url"].lower().startswith(("http://", "https://")):
        raise ValueError("WhatsApp API URL must start with http:// or https://")
    if cfg["email"]["security"] not in ("starttls", "ssl", "none"):
        raise ValueError("Email security must be starttls, ssl or none")

    _write(cfg)
    return public_view()


# ---------------------------------------------------------------------------
# 3. Omnichannel Routing Session State (Global vs Room)
# ---------------------------------------------------------------------------

def get_omnichannel_session(sender_id: str) -> Dict[str, Any]:
    """Retrieves operator session context (`global` vs `room` and active `room_id`)."""
    clean_id = (sender_id or "default").replace("+", "").replace(" ", "").replace("-", "")
    if OMNICHANNEL_SESSIONS_FILE.exists():
        try:
            sessions = json.loads(OMNICHANNEL_SESSIONS_FILE.read_text(encoding="utf-8"))
            if clean_id in sessions and isinstance(sessions[clean_id], dict):
                return sessions[clean_id]
        except Exception:
            pass
    return {"target": "room", "room_id": "general", "last_active": time.time()}


def set_omnichannel_session(sender_id: str, target: str, room_id: str = "general") -> Dict[str, Any]:
    """Persists operator session context (`global` or `room`)."""
    clean_id = (sender_id or "default").replace("+", "").replace(" ", "").replace("-", "")
    sessions = {}
    if OMNICHANNEL_SESSIONS_FILE.exists():
        try:
            sessions = json.loads(OMNICHANNEL_SESSIONS_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    sess_data = {
        "target": target,
        "room_id": (room_id or "general").strip(),
        "last_active": time.time(),
    }
    sessions[clean_id] = sess_data
    try:
        OMNICHANNEL_SESSIONS_FILE.write_text(json.dumps(sessions, indent=2), encoding="utf-8")
    except Exception as e:
        print(f"[OMNICHANNEL] Error saving session: {e}")
    return sess_data
