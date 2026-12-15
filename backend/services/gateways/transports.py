"""
NexusDesk Gateways Outbound Transports & Operator Escalation
===========================================================
Part of NexusDesk Outbound Gateways Service (BL-SYS-01 & BL-SYS-63).

Provides blocking transport senders (Telegram, WhatsApp Cloud API & Baileys QR,
SMTP Email, HTTP Webhook, Google Drive upload), operator notification fan-out
with dedupe/trigger gating, and authorized agent outbound file/message dispatch.
"""

import asyncio
import json
import mimetypes
import re
import smtplib
import ssl
import time
import urllib.error
import urllib.request
import uuid as _uuid
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Dict, Optional

from services.gateways.store import (
    DEDUPE_SECONDS,
    ESCALATION_EVENTS,
    SECRET_FIELDS,
    _last_sent,
    _redact,
    load_gateways,
)


# ---------------------------------------------------------------------------
# 1. Room Display Helper
# ---------------------------------------------------------------------------

def get_room_display_name(room_id: Optional[str]) -> str:
    """Resolves human-readable room title from `room_id` (stripping redundant prefixes)."""
    if not room_id:
        return ""
    rid = str(room_id).strip()
    if not rid or rid.lower() == "general":
        return "General"
    try:
        from services.war_room.participants import get_all_rooms
        for r in get_all_rooms():
            if r.get("id") == rid:
                name = (r.get("name") or r.get("topic") or "").strip()
                if name:
                    return re.sub(r"^(?:war\s*room:\s*)", "", name, flags=re.IGNORECASE).strip()
    except Exception:
        pass
    return rid


# ---------------------------------------------------------------------------
# 2. Blocking Channel Senders (run via asyncio.to_thread)
# ---------------------------------------------------------------------------

def _send_telegram(cfg: Dict[str, Any], title: str, body: str) -> None:
    if not cfg["bot_token"] or not cfg["chat_id"]:
        raise ValueError("Telegram bot token and chat id are required")
    url = f"https://api.telegram.org/bot{cfg['bot_token']}/sendMessage"
    payload = json.dumps({"chat_id": cfg["chat_id"], "text": f"{title}\n\n{body}"[:4000]}).encode()
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = json.loads(resp.read().decode() or "{}")
            if not data.get("ok"):
                raise RuntimeError(data.get("description", "Telegram rejected the message"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:200]
        raise RuntimeError(f"Telegram HTTP {e.code}: {detail}")


def _send_whatsapp_api(cfg: Dict[str, Any], title: str, body: str) -> None:
    """Option A: Official WhatsApp Cloud API or Business HTTP Gateway."""
    phone = (cfg.get("recipient_phone") or "").strip().replace("+", "").replace(" ", "").replace("-", "")
    api_url = (cfg.get("api_url") or "").strip()
    api_token = (cfg.get("api_token") or "").strip()
    phone_id = (cfg.get("phone_number_id") or "").strip()

    if not api_url:
        if phone_id:
            api_url = f"https://graph.facebook.com/v21.0/{phone_id}/messages"
        else:
            raise ValueError("WhatsApp API URL or Phone Number ID is required")
    if not phone:
        raise ValueError("Recipient phone number is required (E.164 without +, e.g. 62812345678)")

    payload = {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": phone,
        "type": "text",
        "text": {"preview_url": False, "body": f"*{title}*\n\n{body}"[:4096]},
    }
    headers = {"Content-Type": "application/json"}
    if api_token:
        headers["Authorization"] = f"Bearer {api_token}"

    req = urllib.request.Request(api_url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            res_data = json.loads(resp.read().decode() or "{}")
            if resp.status >= 400 or "error" in res_data:
                err_msg = res_data.get("error", {}).get("message") or f"HTTP {resp.status}"
                raise RuntimeError(f"WhatsApp API Error: {err_msg}")
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:250]
        raise RuntimeError(f"WhatsApp HTTP {e.code}: {detail}")


def _send_whatsapp_qr(cfg: Dict[str, Any], title: str, body: str) -> None:
    """Option B: WhatsApp paired via Baileys Multi-Device bridge."""
    recipient = cfg.get("recipient_phone") or cfg.get("qr_paired_number")
    if not recipient:
        try:
            from services.whatsapp_manager import get_bridge_status
            recipient = get_bridge_status().get("phone")
        except Exception:
            pass
    if not recipient:
        raise ValueError("No recipient phone number configured for WhatsApp QR gateway (either pair a device or enter a recipient phone)")
    try:
        from services.whatsapp_manager import bridge_send_message
        bridge_send_message(recipient, f"*{title}*\n\n{body}")
    except Exception as e:
        raise RuntimeError(f"WhatsApp bridge dispatch failed: {e}")


def _send_whatsapp(cfg: Dict[str, Any], title: str, body: str) -> None:
    if cfg.get("mode", "api") == "qr":
        _send_whatsapp_qr(cfg, title, body)
    else:
        _send_whatsapp_api(cfg, title, body)


def _send_email(cfg: Dict[str, Any], title: str, body: str) -> None:
    if not cfg["smtp_host"] or not cfg["to_addr"]:
        raise ValueError("SMTP host and recipient are required")
    msg = EmailMessage()
    msg["Subject"] = title
    msg["From"] = cfg["from_addr"] or cfg["username"] or "nexusdesk@localhost"
    msg["To"] = cfg["to_addr"]
    msg.set_content(body)
    port = int(cfg["smtp_port"] or 587)
    if cfg["security"] == "ssl":
        server = smtplib.SMTP_SSL(cfg["smtp_host"], port, timeout=15, context=ssl.create_default_context())
    else:
        server = smtplib.SMTP(cfg["smtp_host"], port, timeout=15)
    try:
        server.ehlo()
        if cfg["security"] == "starttls":
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
        if cfg["username"]:
            server.login(cfg["username"], cfg["password"])
        server.send_message(msg)
    finally:
        try:
            server.quit()
        except Exception:
            pass


def _send_webhook(cfg: Dict[str, Any], title: str, body: str, event: str) -> None:
    if not cfg["url"]:
        raise ValueError("Webhook URL is required")
    headers = {"Content-Type": "application/json"}
    if cfg["bearer_token"]:
        headers["Authorization"] = f"Bearer {cfg['bearer_token']}"
    payload = json.dumps({"source": "nexusdesk", "event": event, "title": title, "text": f"{title}\n{body}", "body": body}).encode()
    req = urllib.request.Request(cfg["url"], data=payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status >= 400:
                raise RuntimeError(f"Webhook HTTP {resp.status}")
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Webhook HTTP {e.code}")


def _test_google_drive(cfg: Dict[str, Any]) -> str:
    """Validates Google Drive API credentials by querying drive metadata."""
    auth_type = cfg.get("auth_type", "service_account")
    sa_json = (cfg.get("service_account_json") or "").strip()
    api_key = (cfg.get("api_key") or "").strip()
    folder_id = (cfg.get("target_folder_id") or "").strip()

    if auth_type == "service_account":
        if not sa_json:
            raise ValueError("Service Account JSON credentials are required")
        try:
            info = json.loads(sa_json)
        except Exception as e:
            raise ValueError(f"Invalid Service Account JSON: {e}")

        try:
            from google.oauth2 import service_account
            from googleapiclient.discovery import build

            scopes = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive.readonly"]
            creds = service_account.Credentials.from_service_account_info(info, scopes=scopes)
            service = build("drive", "v3", credentials=creds)

            about = service.about().get(fields="user(displayName,emailAddress),storageQuota").execute()
            user_info = about.get("user", {})
            user_name = user_info.get("displayName") or user_info.get("emailAddress") or "Service Account"

            folder_note = ""
            if folder_id:
                folder_meta = service.files().get(fileId=folder_id, fields="id,name,mimeType").execute()
                folder_note = f" Target folder '{folder_meta.get('name')}' verified."
            return f"Connected as '{user_name}'.{folder_note} Google Drive API active ✓"
        except Exception as e:
            raise RuntimeError(f"Google Drive API error: {e}")

    if not api_key:
        raise ValueError("Google Drive API Key is required")
    url = f"https://www.googleapis.com/drive/v3/about?key={api_key}&fields=kind"
    req = urllib.request.Request(url)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode() or "{}")
            if "error" in data:
                raise RuntimeError(data["error"].get("message", "API Key verification failed"))
            return "Google Drive API Key verified successfully ✓"
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:200]
        raise RuntimeError(f"Google Drive HTTP {e.code}: {detail}")


def _dispatch(channel: str, cfg: Dict[str, Any], title: str, body: str, event: str) -> Optional[str]:
    if channel == "telegram":
        _send_telegram(cfg, title, body)
    elif channel == "whatsapp":
        _send_whatsapp(cfg, title, body)
    elif channel == "email":
        _send_email(cfg, title, body)
    elif channel == "webhook":
        _send_webhook(cfg, title, body, event)
    elif channel == "google_drive":
        return _test_google_drive(cfg)
    else:
        raise ValueError(f"Unknown channel '{channel}'")
    return None


def _send_telegram_file(cfg: Dict[str, Any], file_path: str, caption: str) -> None:
    """Uploads and sends a document/file to the operator's Telegram chat_id via Bot API."""
    if not cfg.get("bot_token") or not cfg.get("chat_id"):
        raise ValueError("Telegram bot token and chat id are required")
    p = Path(file_path)
    if not p.exists():
        raise ValueError(f"File not found: {file_path}")
    boundary = f"----NexusDeskBoundary{_uuid.uuid4().hex}"
    url = f"https://api.telegram.org/bot{cfg['bot_token']}/sendDocument"

    body_parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n{cfg["chat_id"]}\r\n'.encode()
    ]
    if caption:
        body_parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n{caption[:1000]}\r\n'.encode()
        )
    body_parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="document"; filename="{p.name}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode()
        + p.read_bytes()
        + b"\r\n"
    )
    body_parts.append(f"--{boundary}--\r\n".encode())
    payload = b"".join(body_parts)

    req = urllib.request.Request(
        url, data=payload, headers={"Content-Type": f"multipart/form-data; boundary={boundary}"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        res_data = json.loads(resp.read().decode() or "{}")
        if not res_data.get("ok"):
            raise RuntimeError(res_data.get("description", "Telegram file upload failed"))


def _send_email_with_attachment(cfg: Dict[str, Any], title: str, body: str, file_path: Optional[str] = None) -> None:
    if not cfg.get("smtp_host") or not cfg.get("to_addr"):
        raise ValueError("SMTP host and recipient are required")
    msg = EmailMessage()
    msg["Subject"] = title
    msg["From"] = cfg.get("from_addr") or cfg.get("username") or "nexusdesk@localhost"
    msg["To"] = cfg["to_addr"]
    msg.set_content(body)

    if file_path and Path(file_path).exists():
        fp = Path(file_path)
        ctype, _ = mimetypes.guess_type(str(fp))
        if not ctype:
            ctype = "application/octet-stream"
        maintype, subtype = ctype.split("/", 1)
        msg.add_attachment(fp.read_bytes(), maintype=maintype, subtype=subtype, filename=fp.name)

    port = int(cfg.get("smtp_port") or 587)
    if cfg.get("security") == "ssl":
        server = smtplib.SMTP_SSL(cfg["smtp_host"], port, timeout=20, context=ssl.create_default_context())
    else:
        server = smtplib.SMTP(cfg["smtp_host"], port, timeout=20)
    try:
        server.ehlo()
        if cfg.get("security") == "starttls":
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
        if cfg.get("username"):
            server.login(cfg["username"], cfg.get("password", ""))
        server.send_message(msg)
    finally:
        try:
            server.quit()
        except Exception:
            pass


def _upload_file_to_google_drive(cfg: Dict[str, Any], file_path: str, description: str = "") -> str:
    """Uploads a deliverable/report file to the configured Google Drive folder."""
    p = Path(file_path)
    if not p.exists():
        raise ValueError(f"File not found: {file_path}")
    sa_json = (cfg.get("service_account_json") or "").strip()
    if not sa_json:
        raise ValueError("Google Drive upload requires Service Account JSON credentials")
    info = json.loads(sa_json)
    from google.oauth2 import service_account
    from googleapiclient.discovery import build
    from googleapiclient.http import MediaFileUpload

    scopes = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive"]
    creds = service_account.Credentials.from_service_account_info(info, scopes=scopes)
    service = build("drive", "v3", credentials=creds)

    file_metadata: Dict[str, Any] = {"name": p.name}
    if description:
        file_metadata["description"] = description[:500]
    folder_id = (cfg.get("target_folder_id") or "").strip()
    if folder_id:
        file_metadata["parents"] = [folder_id]

    media = MediaFileUpload(str(p), resumable=False)
    uploaded = service.files().create(body=file_metadata, media_body=media, fields="id,name,webViewLink").execute()
    return uploaded.get("webViewLink") or uploaded.get("id") or p.name


# ---------------------------------------------------------------------------
# 3. Public Test Ping, Escalation Fan-Out & Agent Outbound Dispatch
# ---------------------------------------------------------------------------

async def send_test(channel: str) -> Dict[str, Any]:
    """Sends a test ping or verifies credentials through the given gateway channel."""
    if channel not in SECRET_FIELDS and channel != "whatsapp":
        raise ValueError(f"Unknown channel '{channel}'")
    cfg = load_gateways()[channel]
    try:
        note = await asyncio.to_thread(
            _dispatch,
            channel,
            cfg,
            "NexusDesk test ping",
            "If you can read this, the outbound gateway works. 🚀",
            "test_ping",
        )
        return {"ok": True, "message": note or "Test ping delivered successfully ✓"}
    except Exception as e:
        return {"ok": False, "error": _redact(str(e), cfg)}


async def notify_operator(
    event: str,
    title: str,
    body: str,
    trigger: Optional[str] = None,
    connected_clients: Optional[int] = None,
    target_channels: Optional[list[str]] = None,
    dedupe_id: Optional[str] = None,
    dedupe_seconds: int = DEDUPE_SECONDS,
) -> Dict[str, Any]:
    """Fan-out to enabled channels respecting trigger toggles, disconnected-only mode, and dedupe."""
    all_cfg = load_gateways()
    triggers = all_cfg["triggers"]
    if trigger and not triggers.get(trigger, False):
        return {"sent": [], "skipped": "trigger_disabled"}
    if triggers.get("only_when_disconnected") and connected_clients:
        return {"sent": [], "skipped": "operator_connected"}

    key = f"{event}:{dedupe_id}" if dedupe_id else f"{event}:{title}"
    now = time.time()
    if now - _last_sent.get(key, 0) < dedupe_seconds:
        return {"sent": [], "skipped": "deduped"}

    channels_to_use = target_channels if target_channels is not None else ["telegram", "whatsapp", "email", "webhook"]
    results: Dict[str, Any] = {}
    for channel in channels_to_use:
        cfg = all_cfg.get(channel, {})
        if not cfg.get("enabled"):
            continue
        try:
            await asyncio.to_thread(_dispatch, channel, cfg, title, body, event)
            results[channel] = "ok"
        except Exception as e:
            results[channel] = _redact(str(e), cfg)[:200]

    if results:
        _last_sent[key] = now
    return {"sent": results}


async def escalate_event(event_type: str, data: Dict[str, Any], connected_clients: int) -> None:
    """Fire-and-forget escalation handler called from `broadcast_event`."""
    spec = ESCALATION_EVENTS.get(event_type)
    if not spec:
        return
    origin_ch = (data.get("origin_channel") or "web").strip().lower()
    if event_type == "war_room_user_mentioned" and origin_ch in ("web", "ui", "internal", "scheduler"):
        return

    trigger, title = spec
    room = data.get("room_id", "?")
    room_label = get_room_display_name(room) if room != "?" else "?"
    task_id = data.get("task_id", "?")
    dedupe_id: Optional[str] = None
    dedupe_seconds = DEDUPE_SECONDS
    target_ch = None

    if event_type == "war_room_user_mentioned":
        agent = data.get("agent", "An agent")
        text = (data.get("text") or "")[:600]
        body = f"{agent} tagged you in room '{room_label}' and is waiting for your reply.\n\n{text}"
        target_ch = [origin_ch] if origin_ch in ("whatsapp", "telegram", "email", "webhook") else None
    elif event_type == "war_room_task_registered":
        agent = data.get("agent", "Agent")
        desc = (data.get("description") or "Background process")[:220]
        timeout_s = int(data.get("timeout") or 600)
        timeout_lbl = f"{round(timeout_s / 60)}m" if timeout_s >= 60 else f"{timeout_s}s"
        body = (
            f"⏳ [{room_label}] @{agent} initiated background process:\n"
            f"*{desc}*\n"
            f"(Task {task_id}, timeout {timeout_lbl})"
        )
        dedupe_id = f"start:{task_id}"
    elif event_type == "war_room_task_progress":
        elapsed = float(data.get("elapsed") or 0)
        # Skip immediate early poll ticks; throttle periodic progress alerts per task
        if elapsed < 30:
            return
        agent = data.get("agent", "Agent")
        desc = (data.get("description") or "Background process")[:160]
        latest = (data.get("latest_progress") or "Running...")[:180]
        body = (
            f"⚙️ [{room_label}] @{agent} background process running ({int(elapsed)}s):\n"
            f"*{desc}*\n"
            f"Latest: {latest}"
        )
        dedupe_id = f"progress:{task_id}"
        dedupe_seconds = 180
    elif event_type == "war_room_task_completed":
        agent = data.get("agent", "Agent")
        dur = data.get("duration", "?")
        desc = (data.get("description") or "Background task")[:220]
        arts = data.get("artifacts", [])
        arts_info = f"\nDeliverables: {', '.join(arts[:3])}" if arts else ""
        body = f"✅ [{room_label}] @{agent} background process complete ({dur}s):\n*{desc}*{arts_info}"
        dedupe_id = f"done:{task_id}"
    else:
        agent = data.get("agent", "Agent")
        desc = (data.get("description") or "")[:220]
        body = (
            f"⚠️ [{room_label}] @{agent} task {task_id}: {data.get('status', 'failed')} "
            f"(exit {data.get('exit_code')}).\n{desc}"
        )
        dedupe_id = f"fail:{task_id}"

    try:
        await notify_operator(
            event_type,
            f"NexusDesk: {title}",
            body,
            trigger=trigger,
            connected_clients=connected_clients,
            target_channels=target_ch,
            dedupe_id=dedupe_id,
            dedupe_seconds=dedupe_seconds,
        )
    except Exception as e:
        print(f"[GATEWAYS] escalation error: {e}")


def send_outbound_from_agent(
    channel: str,
    message: str,
    agent_name: str,
    room_id: Optional[str] = None,
    recipient: Optional[str] = None,
    file_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Dispatches an outbound message or deliverable strictly to verified operator endpoints."""
    all_cfg = load_gateways()
    omni = all_cfg.get("omnichannel", {})
    strict_global = omni.get("strict_operator_only", True)

    if channel == "all":
        dispatched = {}
        for ch in ["whatsapp", "telegram", "email", "webhook", "google_drive"]:
            if all_cfg.get(ch, {}).get("enabled"):
                if ch == "google_drive" and not file_path:
                    continue
                try:
                    res = send_outbound_from_agent(ch, message, agent_name, room_id, None, file_path)
                    dispatched[ch] = res.get("target", "ok")
                except Exception as e:
                    dispatched[ch] = f"error: {e}"
        return {"ok": True, "channel": "all", "target": ", ".join(f"{k}:{v}" for k, v in dispatched.items()) or "none"}

    cfg = all_cfg.get(channel)
    if not cfg or not cfg.get("enabled"):
        raise ValueError(f"Gateway channel '{channel}' is not configured or not enabled.")

    title = f"NexusDesk [{agent_name}]"
    body = message.strip()
    if room_id:
        room_label = get_room_display_name(room_id)
        body = f"[{room_label}] {body}"

    active_cfg = dict(cfg)

    if channel == "whatsapp":
        user_num = cfg.get("user_phone") or cfg.get("recipient_phone") or cfg.get("qr_paired_number")
        if not user_num:
            raise ValueError("No authorized User WhatsApp number configured in System Gateways.")
        clean_user_num = user_num.replace("+", "").replace(" ", "").replace("-", "")
        if strict_global or cfg.get("only_user_number", True) or not recipient:
            recipient = clean_user_num
        else:
            clean_recip = recipient.replace("+", "").replace(" ", "").replace("-", "")
            if clean_recip != clean_user_num:
                print(f"[GATEWAYS] Security redirect: Agent targeted +{recipient}, enforced User +{clean_user_num}")
                recipient = clean_user_num
        active_cfg["recipient_phone"] = recipient
        active_cfg["qr_paired_number"] = recipient
        active_cfg["user_phone"] = recipient
    elif channel == "telegram":
        auth_chat = str(cfg.get("chat_id") or "").strip()
        if strict_global or cfg.get("only_user_chat_id", True) or not recipient:
            recipient = auth_chat
        active_cfg["chat_id"] = recipient
    elif channel == "email":
        auth_email = (cfg.get("to_addr") or "").strip()
        if strict_global or cfg.get("only_user_email", True) or not recipient:
            recipient = auth_email
        active_cfg["to_addr"] = recipient

    if file_path and Path(file_path).exists():
        if channel == "whatsapp":
            from services.whatsapp_manager import bridge_send_file
            bridge_send_file(recipient, file_path, body)
        elif channel == "telegram":
            _send_telegram_file(active_cfg, file_path, f"{title}\n{body}")
        elif channel == "email":
            _send_email_with_attachment(active_cfg, title, body, file_path)
        elif channel == "google_drive":
            link = _upload_file_to_google_drive(active_cfg, file_path, body)
            return {"ok": True, "channel": "google_drive", "target": link}
        else:
            _dispatch(channel, active_cfg, title, f"{body}\n\n[Deliverable File: {file_path}]", "agent_dispatch")
    else:
        if channel == "google_drive":
            note = _test_google_drive(active_cfg)
            return {"ok": True, "channel": "google_drive", "target": note}
        _dispatch(channel, active_cfg, title, body, "agent_dispatch")

    target = (
        recipient
        or active_cfg.get("user_phone")
        or active_cfg.get("recipient_phone")
        or active_cfg.get("qr_paired_number")
        or active_cfg.get("chat_id")
        or active_cfg.get("to_addr")
        or "operator"
    )
    return {"ok": True, "channel": channel, "target": target}
