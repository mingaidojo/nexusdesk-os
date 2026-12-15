"""
NexusDesk Gateways Channel Pairing & QR Onboarding
==================================================
Part of NexusDesk Outbound Gateways Service (BL-SYS-01).

Handles WhatsApp Web Multi-Device QR pairing (Baileys bridge) and
Telegram Bot `getMe` / `getUpdates` 5-digit pairing verification.
"""

import asyncio
import json
import os
import random
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

from services.gateways.store import MASK, WHATSAPP_SESSION_FILE, _write, load_gateways

_tg_pairing_state: Dict[str, Any] = {
    "code": None,
    "created_at": 0,
    "bot_username": None,
}


# ---------------------------------------------------------------------------
# 1. WhatsApp QR Pairing (Baileys Bridge)
# ---------------------------------------------------------------------------

def generate_whatsapp_qr() -> Dict[str, Any]:
    """Retrieves an authentic Multi-Device QR code SVG from the Baileys WhatsApp bridge."""
    from services.whatsapp_manager import get_bridge_status, start_bridge_pairing

    status = get_bridge_status()
    if status.get("paired"):
        cfg = load_gateways()
        if not cfg["whatsapp"].get("qr_paired"):
            cfg["whatsapp"]["qr_paired"] = True
            cfg["whatsapp"]["qr_paired_number"] = status.get("phone", "")
            _write(cfg)
        return {
            "status": "connected",
            "paired": True,
            "phone": status.get("phone"),
            "qr_svg": "",
            "instructions": "Device is already paired and connected.",
        }

    pair_res = start_bridge_pairing()
    return {
        "status": pair_res.get("status", "ready"),
        "paired": pair_res.get("paired", False),
        "phone": pair_res.get("phone"),
        "qr_svg": pair_res.get("qr_svg", ""),
        "instructions": "Open WhatsApp on your phone -> Settings -> Linked Devices -> Link a Device -> Scan this QR Code.",
    }


def confirm_whatsapp_qr_pairing(phone_number: str = "") -> Dict[str, Any]:
    """Confirms WhatsApp QR pairing status and persists enabled QR mode."""
    from services.whatsapp_manager import get_bridge_status
    status = get_bridge_status()
    clean_phone = status.get("phone") or phone_number.strip().replace("+", "").replace(" ", "").replace("-", "")

    cfg = load_gateways()
    cfg["whatsapp"]["qr_paired"] = bool(status.get("paired") or clean_phone)
    if clean_phone:
        cfg["whatsapp"]["qr_paired_number"] = clean_phone
    cfg["whatsapp"]["enabled"] = True
    cfg["whatsapp"]["mode"] = "qr"
    _write(cfg)

    session_info = {
        "paired_at": time.time(),
        "phone": clean_phone,
        "status": "connected" if cfg["whatsapp"]["qr_paired"] else "disconnected",
    }
    try:
        WHATSAPP_SESSION_FILE.write_text(json.dumps(session_info, indent=2), encoding="utf-8")
    except Exception:
        pass
    return {"status": "paired" if cfg["whatsapp"]["qr_paired"] else "unpaired", "phone": clean_phone}


def disconnect_whatsapp_qr() -> Dict[str, Any]:
    """Logs out device and unlinks session from live Baileys bridge."""
    try:
        from services.whatsapp_manager import bridge_disconnect
        bridge_disconnect()
    except Exception as e:
        print(f"[GATEWAYS] WhatsApp bridge disconnect error: {e}")

    cfg = load_gateways()
    cfg["whatsapp"]["qr_paired"] = False
    cfg["whatsapp"]["qr_paired_number"] = ""
    _write(cfg)
    if WHATSAPP_SESSION_FILE.exists():
        try:
            WHATSAPP_SESSION_FILE.unlink()
        except Exception:
            pass
    return {"status": "disconnected"}


# ---------------------------------------------------------------------------
# 2. Telegram QR Pairing & Auto Operator Detection
# ---------------------------------------------------------------------------

def _render_qr_svg(url: str) -> str:
    """Generates an inline SVG QR code using the installed node-qrcode library."""
    node_script = (
        "const qrcode = require('qrcode');"
        f"qrcode.toString({json.dumps(url)}, {{ type: 'svg', margin: 1, width: 220 }}, (err, svg) => {{"
        "  if (err) { console.error(err); process.exit(1); }"
        "  process.stdout.write(svg);"
        "});"
    )
    env = os.environ.copy()
    node_modules_path = str(Path(__file__).resolve().parent.parent / "whatsapp" / "node_modules")
    env["NODE_PATH"] = f"{node_modules_path}:{env.get('NODE_PATH', '')}"
    try:
        proc = subprocess.run(["node", "-e", node_script], capture_output=True, text=True, env=env, timeout=8)
        if proc.returncode == 0 and proc.stdout.strip().startswith("<svg"):
            return proc.stdout.strip()
    except Exception as e:
        print(f"[GATEWAYS] QR SVG generation error: {e}")
    return ""


async def generate_telegram_qr(token: Optional[str] = None) -> Dict[str, Any]:
    """
    Queries Telegram `getMe`, generates a 5-digit verification code and deep-link
    (`https://t.me/<username>?start=<code>`), and renders an SVG QR code.
    """
    cfg = load_gateways()
    tg = cfg.get("telegram", {})
    raw_token = (token or "").strip()
    if not raw_token or raw_token == MASK or "•" in raw_token:
        bot_token = (tg.get("bot_token") or "").strip()
    else:
        bot_token = raw_token
    if not bot_token:
        raise ValueError("Please enter a Telegram Bot Token first.")

    def _fetch_me(tk: str):
        u = f"https://api.telegram.org/bot{tk}/getMe"
        req = urllib.request.Request(u, headers={"User-Agent": "NexusDesk/1.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode() or "{}")

    try:
        data = await asyncio.to_thread(_fetch_me, bot_token)
    except urllib.error.HTTPError as e:
        err_msg = e.read().decode(errors="replace")[:200]
        raise ValueError(f"Telegram API error (HTTP {e.code}): {err_msg}")
    except Exception as e:
        raise ValueError(f"Failed to connect to Telegram API: {e}")

    if not data.get("ok"):
        raise ValueError(f"Telegram error: {data.get('description', 'Invalid token')}")

    result = data.get("result") or {}
    username = result.get("username", "")
    bot_id = result.get("id")
    first_name = result.get("first_name", "Bot")
    if not username:
        raise ValueError("The bot does not have a public username configured on Telegram.")

    five_digit_code = str(random.randint(10000, 99999))
    _tg_pairing_state["code"] = five_digit_code
    _tg_pairing_state["created_at"] = time.time()
    _tg_pairing_state["bot_username"] = username

    bot_url = f"https://t.me/{username}?start={five_digit_code}"
    qr_svg = await asyncio.to_thread(_render_qr_svg, bot_url)

    if raw_token and raw_token != MASK and "•" not in raw_token and raw_token != tg.get("bot_token"):
        cfg["telegram"]["bot_token"] = raw_token
        _write(cfg)

    return {
        "ok": True,
        "bot_id": bot_id,
        "bot_name": first_name,
        "bot_username": username,
        "bot_url": bot_url,
        "pairing_code": five_digit_code,
        "qr_svg": qr_svg,
        "chat_id": tg.get("chat_id") or "",
        "instructions": f"Scan with phone or open {bot_url} and tap START in Telegram to link automatically.",
    }


async def detect_telegram_operator_chat(token: Optional[str] = None) -> Dict[str, Any]:
    """
    Polls recent Telegram updates to detect and lock the authorized operator Chat ID,
    prioritizing a match against the active 5-digit pairing code.
    """
    cfg = load_gateways()
    tg = cfg.get("telegram", {})
    raw_token = (token or "").strip()
    if not raw_token or raw_token == MASK or "•" in raw_token:
        bot_token = (tg.get("bot_token") or "").strip()
    else:
        bot_token = raw_token
    if not bot_token:
        raise ValueError("Please enter a Telegram Bot Token first.")

    active_code = _tg_pairing_state.get("code")

    def _fetch_recent(tk: str):
        u = f"https://api.telegram.org/bot{tk}/getUpdates?limit=25"
        req = urllib.request.Request(u, headers={"User-Agent": "NexusDesk/1.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode() or "{}")

    try:
        data = await asyncio.to_thread(_fetch_recent, bot_token)
    except Exception as e:
        raise ValueError(f"Failed to check updates: {e}")

    updates = data.get("result") or []
    detected_user = None

    if active_code:
        for upd in reversed(updates):
            msg = upd.get("message") or upd.get("edited_message") or {}
            text = (msg.get("text") or "").strip()
            chat = msg.get("chat") or {}
            cid = str(chat.get("id") or "")
            from_user = msg.get("from") or {}
            if cid and active_code in text:
                detected_user = {
                    "chat_id": cid,
                    "first_name": from_user.get("first_name", ""),
                    "username": from_user.get("username", ""),
                    "matched_code": True,
                    "text": text,
                }
                break

    if not detected_user:
        for upd in reversed(updates):
            msg = upd.get("message") or upd.get("edited_message") or {}
            from_user = msg.get("from") or {}
            chat = msg.get("chat") or {}
            cid = str(chat.get("id") or "")
            if cid:
                detected_user = {
                    "chat_id": cid,
                    "first_name": from_user.get("first_name", ""),
                    "username": from_user.get("username", ""),
                    "matched_code": False,
                    "text": msg.get("text", ""),
                }
                break

    if not detected_user:
        return {
            "ok": False,
            "paired": False,
            "message": "No recent interactions found. Tap START or send your code in Telegram.",
        }

    cfg["telegram"]["chat_id"] = detected_user["chat_id"]
    cfg["telegram"]["enabled"] = True
    _write(cfg)

    try:
        greeting_text = (
            "✅ *NexusDesk Operator Linked!*\n\n"
            f"Hello {detected_user.get('first_name') or 'Operator'}! Your Telegram chat is now paired and locked as the authorized operator.\n"
            "You can now manage War Rooms, query VPS status (`/global`), and receive agent deliverables right here."
        )
        url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
        payload = json.dumps({"chat_id": detected_user["chat_id"], "text": greeting_text, "parse_mode": "Markdown"}).encode()
        req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
        await asyncio.to_thread(urllib.request.urlopen, req, timeout=5)
    except Exception as e:
        print(f"[GATEWAYS] Error sending Telegram welcome message: {e}")

    return {
        "ok": True,
        "paired": True,
        "chat_id": detected_user["chat_id"],
        "user_label": detected_user["username"] or detected_user["first_name"] or detected_user["chat_id"],
        "first_name": detected_user.get("first_name", ""),
        "message": f"Linked with {detected_user['first_name']} (ID: {detected_user['chat_id']}) ✓",
    }
