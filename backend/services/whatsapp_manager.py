"""
WhatsApp Multi-Device & Multi-Session Bridge Manager for NexusDesk (BL-SYS-01 & BL-EVO-42)

Manages the background Node.js Baileys microservice running on 127.0.0.1:9205.
Provides real WhatsApp Web QR pairing, connection state management, multi-SIM session routing,
and real message & Excel/photo dispatching for Chat Agents and Operator Escalations.
"""

import asyncio
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

BACKEND_DIR = Path(__file__).resolve().parent.parent
WHATSAPP_DIR = BACKEND_DIR / "services" / "whatsapp"
BRIDGE_JS = WHATSAPP_DIR / "index.js"
BRIDGE_URL = "http://127.0.0.1:9205"

_bridge_proc: Optional[subprocess.Popen] = None
_lock = asyncio.Lock()


def _is_bridge_alive() -> bool:
    try:
        req = urllib.request.Request(f"{BRIDGE_URL}/health", method="GET")
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("ok") is True
    except Exception:
        return False


def ensure_bridge_running() -> bool:
    """Spawns the Node.js WhatsApp bridge if it is not currently responding."""
    global _bridge_proc
    if _is_bridge_alive():
        return True

    if not BRIDGE_JS.exists():
        print(f"[WHATSAPP_MGR] Error: Bridge script not found at {BRIDGE_JS}")
        return False

    try:
        from core.config import SHARED_ROOT
        from core.platform_compat import find_executable, subprocess_detached_kwargs
        node_bin = find_executable("node")
        if not node_bin:
            print("[WHATSAPP_MGR] Node.js not found on PATH; skipping WhatsApp Baileys bridge.")
            return False

        env = os.environ.copy()
        env.setdefault("NEXUSDESK_SHARED_DIR", str(SHARED_ROOT))
        env["WHATSAPP_PORT"] = "9205"
        env["WHATSAPP_HOST"] = "127.0.0.1"

        _bridge_proc = subprocess.Popen(
            [node_bin, str(BRIDGE_JS)],
            cwd=str(WHATSAPP_DIR),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **subprocess_detached_kwargs(),
        )
        print(f"[WHATSAPP_MGR] Spawned WhatsApp Baileys bridge (PID {_bridge_proc.pid})")

        # Wait up to 5 seconds for health endpoint
        for _ in range(25):
            time.sleep(0.2)
            if _is_bridge_alive():
                print("[WHATSAPP_MGR] WhatsApp bridge is healthy and responding.")
                return True
        return False
    except Exception as e:
        print(f"[WHATSAPP_MGR] Failed to spawn WhatsApp bridge: {e}")
        return False


async def start_whatsapp_watcher() -> None:
    """Background task to keep the WhatsApp bridge daemon running."""
    while True:
        try:
            await asyncio.to_thread(ensure_bridge_running)
            await asyncio.sleep(15)
        except asyncio.CancelledError:
            break
        except Exception as e:
            print(f"[WHATSAPP_MGR] Watcher error: {e}")
            await asyncio.sleep(5)


async def shutdown_whatsapp_bridge() -> None:
    """Shuts down the Node.js subprocess on server exit."""
    global _bridge_proc
    if _bridge_proc and _bridge_proc.poll() is None:
        try:
            _bridge_proc.terminate()
            _bridge_proc.wait(timeout=2)
        except Exception:
            try:
                _bridge_proc.kill()
            except Exception:
                pass
    _bridge_proc = None


# ---------------------------------------------------------------------------
# Global Session Helpers (Legacy Operator Gateway)
# ---------------------------------------------------------------------------

def get_bridge_status() -> Dict[str, Any]:
    """Retrieves current connection status, pairing state, and QR SVG from global session."""
    return get_session_status("global")


def start_bridge_pairing() -> Dict[str, Any]:
    """Requests a fresh QR code from global WhatsApp session."""
    return start_session_pairing("global")


def bridge_send_message(to: str, message: str) -> Dict[str, Any]:
    """Sends a WhatsApp message via global session."""
    return send_session_message("global", to, message)


def bridge_send_file(to: str, file_path: str, caption: str = "") -> Dict[str, Any]:
    """Sends a report or result file via global session."""
    return send_session_file("global", to, file_path, caption)


def bridge_disconnect() -> Dict[str, Any]:
    """Logs out and disconnects the global WhatsApp session."""
    return disconnect_session("global")


# ---------------------------------------------------------------------------
# Multi-Session & Chat Agent Helpers (BL-EVO-42)
# ---------------------------------------------------------------------------

def list_all_sessions() -> List[Dict[str, Any]]:
    """Lists all active and configured WhatsApp sessions."""
    ensure_bridge_running()
    try:
        req = urllib.request.Request(f"{BRIDGE_URL}/sessions", method="GET")
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("sessions", [])
    except Exception as e:
        print(f"[WHATSAPP_MGR] list_all_sessions error: {e}")
        return []


def get_session_status(session_id: str) -> Dict[str, Any]:
    """Retrieves connection status and QR code for a specific agent session."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    target_url = f"{BRIDGE_URL}/status" if sid == "global" else f"{BRIDGE_URL}/sessions/{sid}/status"
    try:
        req = urllib.request.Request(target_url, method="GET")
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        return {
            "session_id": sid,
            "status": "bridge_offline",
            "paired": False,
            "phone": None,
            "qr_svg": "",
            "error": str(e),
        }


def start_session_pairing(session_id: str) -> Dict[str, Any]:
    """Starts pairing handshake and returns fresh QR SVG for a specific agent session."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    target_url = f"{BRIDGE_URL}/pair/start" if sid == "global" else f"{BRIDGE_URL}/sessions/{sid}/pair/start"
    try:
        req = urllib.request.Request(target_url, data=b"{}", method="POST")
        req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=12.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        return {
            "session_id": sid,
            "status": "error",
            "paired": False,
            "phone": None,
            "qr_svg": "",
            "error": f"Failed to connect to WhatsApp bridge: {e}",
        }


def send_session_message(session_id: str, to: str, message: str, mentions: Any = None) -> Dict[str, Any]:
    """Sends a WhatsApp text message through a specific Chat Agent's physical SIM session, optionally with interactive mentions."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    target_url = f"{BRIDGE_URL}/send" if sid == "global" else f"{BRIDGE_URL}/sessions/{sid}/send"
    post_data = {"to": to, "message": message}
    if mentions:
        post_data["mentions"] = mentions
    payload = json.dumps(post_data).encode("utf-8")
    req = urllib.request.Request(target_url, data=payload, method="POST")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=12.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8")
        err_msg = None
        try:
            err_json = json.loads(err_body)
            err_msg = err_json.get("error") or err_body
        except Exception:
            err_msg = f"HTTP {e.code}: {err_body}"
        raise RuntimeError(err_msg)
    except Exception as e:
        raise RuntimeError(f"WhatsApp session [{sid}] dispatch failed: {e}")


def send_session_file(session_id: str, to: str, file_path: str, caption: str = "", ptt: bool = False) -> Dict[str, Any]:
    """Sends a photo, audio/voice note, document (.xlsx, .pdf), or report file through a specific agent's session."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    target_url = f"{BRIDGE_URL}/send-file" if sid == "global" else f"{BRIDGE_URL}/sessions/{sid}/send-file"
    payload = json.dumps({"to": to, "filePath": file_path, "caption": caption, "ptt": bool(ptt)}).encode("utf-8")
    req = urllib.request.Request(target_url, data=payload, method="POST")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=90.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8")
        err_msg = None
        try:
            err_json = json.loads(err_body)
            err_msg = err_json.get("error") or err_body
        except Exception:
            err_msg = f"HTTP {e.code}: {err_body}"
        raise RuntimeError(err_msg)
    except Exception as e:
        raise RuntimeError(f"WhatsApp session [{sid}] file dispatch failed: {e}")


def disconnect_session(session_id: str) -> Dict[str, Any]:
    """Disconnects and logs out a specific agent session."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    target_url = f"{BRIDGE_URL}/disconnect" if sid == "global" else f"{BRIDGE_URL}/sessions/{sid}/disconnect"
    try:
        req = urllib.request.Request(target_url, data=b"{}", method="POST")
        req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=12.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        return {"session_id": sid, "status": "error", "error": str(e)}


def get_session_groups(session_id: str) -> List[Dict[str, Any]]:
    """Fetches live joined WhatsApp Groups for a session so user can pick from a dropdown."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    target_url = f"{BRIDGE_URL}/sessions/{sid}/groups"
    try:
        req = urllib.request.Request(target_url, method="GET")
        with urllib.request.urlopen(req, timeout=6.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("groups", [])
    except Exception as e:
        print(f"[WHATSAPP_MGR] get_session_groups error [{sid}]: {e}")
        return []


def resolve_group_invite(session_id: str, invite_link_or_code: str) -> Dict[str, Any]:
    """Resolves a WhatsApp group invite link or code to its group_id and subject without re-joining."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    import urllib.parse
    qs = urllib.parse.urlencode({"code": invite_link_or_code})
    target_url = f"{BRIDGE_URL}/sessions/{sid}/groups/resolve-invite?{qs}"
    try:
        req = urllib.request.Request(target_url, method="GET")
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        return {"ok": False, "error": str(e)}


def get_session_contacts(session_id: str, query: str = "") -> List[Dict[str, Any]]:
    """Queries live WhatsApp cached contact/pushName profiles from the bridge."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    import urllib.parse
    qs = f"?q={urllib.parse.quote(query)}" if query else ""
    target_url = f"{BRIDGE_URL}/sessions/{sid}/contacts{qs}"
    try:
        req = urllib.request.Request(target_url, method="GET")
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("contacts", [])
    except Exception:
        return []


def join_group_via_invite(session_id: str, invite_link_or_code: str) -> Dict[str, Any]:
    """Accepts a WhatsApp group invitation link or code using the agent's active session."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    target_url = f"{BRIDGE_URL}/sessions/{sid}/groups/join-invite"
    payload = json.dumps({"code": invite_link_or_code}).encode("utf-8")
    try:
        req = urllib.request.Request(
            target_url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=12.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        print(f"[WHATSAPP_MGR] join_group_via_invite error [{sid}]: {e}")
        return {"ok": False, "error": str(e)}


def leave_session_group(session_id: str, group_id: str) -> Dict[str, Any]:
    """Leaves a WhatsApp group using the agent's active session."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    target_url = f"{BRIDGE_URL}/sessions/{sid}/groups/leave"
    payload = json.dumps({"group_id": group_id}).encode("utf-8")
    try:
        req = urllib.request.Request(
            target_url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        print(f"[WHATSAPP_MGR] leave_session_group error [{sid}]: {e}")
        return {"ok": False, "error": str(e)}


def send_session_poll(session_id: str, to: str, question: str, options: Any, selectable_count: int = 1) -> Dict[str, Any]:
    """Sends an interactive WhatsApp poll."""
    ensure_bridge_running()
    sid = (session_id or "global").lower().strip()
    if sid == "agent_01":
        sid = "claude"
    target_url = f"{BRIDGE_URL}/sessions/{sid}/send-poll"
    payload = json.dumps({
        "to": to,
        "question": question,
        "options": options,
        "selectable_count": selectable_count
    }).encode("utf-8")
    try:
        req = urllib.request.Request(
            target_url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        _body = ""
        try:
            _body = e.read().decode("utf-8", "ignore")[:300]
        except Exception:
            pass
        print(f"[WHATSAPP_MGR] send_session_poll error [{sid}] to={to!r} q={question!r} opts={options!r}: {e} {_body}")
        return {"ok": False, "error": str(e)}

