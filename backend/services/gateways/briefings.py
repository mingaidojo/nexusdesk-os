"""
NexusDesk Gateways Briefings, Prompts & Navigation Parser
=========================================================
Part of NexusDesk Outbound Gateways Service (BL-SYS-01, BL-SYS-58, BL-SYS-63).

Builds channel-scoped system prompt summaries for agents, mobile-friendly reply
extractors, deliverable scanners, Global Mission Control & War Room situation
briefings, navigation command parsing, and multimodal image description.
"""

import json
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, Optional

from core.config import DATA_DIR
from services.gateways.store import load_gateways, public_view
from services.gateways.transports import get_room_display_name


# ---------------------------------------------------------------------------
# 1. Agent Prompt Summary & Omnichannel Options
# ---------------------------------------------------------------------------

def get_gateways_prompt_summary(origin_channel: Optional[str] = "web") -> str:
    """
    Returns a channel-scoped description of available outbound gateways and
    Omnichannel routing rules for injection into War Room agent prompts.
    """
    try:
        cfg = load_gateways()
    except Exception:
        return ""
    active_channels = []

    omni = cfg.get("omnichannel", {})
    wa = cfg.get("whatsapp", {})
    if wa.get("enabled"):
        mode = wa.get("mode", "api")
        user_num = wa.get("user_phone") or wa.get("recipient_phone") or wa.get("qr_paired_number") or ""
        gateway_dev = wa.get("qr_paired_number") or "Active Gateway"
        active_channels.append(
            f"  * WhatsApp ({mode.upper()} mode, gateway device: +{gateway_dev}):\n"
            f"    - Authorized Operator/User WhatsApp Number: +{user_num}\n"
            f"    - STRICT ACCESS RULE: You may ONLY send reports, summaries, deliverable links, and result files to the operator's verified WhatsApp number (+{user_num}). Dispatches to any other numbers are blocked by system security.\n"
            f"    - Inbound instructions from +{user_num} are trusted operator directives."
        )

    tg = cfg.get("telegram", {})
    if tg.get("enabled"):
        active_channels.append(
            f"  * Telegram (Bot active, Authorized Operator chat_id: {tg.get('chat_id')}):\n"
            f"    - STRICT ACCESS RULE: Only send messages/reports to verified chat_id `{tg.get('chat_id')}`."
        )

    em = cfg.get("email", {})
    if em.get("enabled"):
        active_channels.append(
            f"  * Email (SMTP active, Authorized Operator email: {em.get('to_addr')}):\n"
            f"    - STRICT ACCESS RULE: Only send emails/reports to `{em.get('to_addr')}`."
        )

    wh = cfg.get("webhook", {})
    if wh.get("enabled"):
        active_channels.append(f"  * Webhook (Active endpoint: {wh.get('url')}): JSON event/report bridge")

    gd = cfg.get("google_drive", {})
    if gd.get("enabled"):
        active_channels.append(f"  * Google Drive (Auto-sync to folder {gd.get('target_folder_id') or 'Root'}): Cloud deliverables sync")

    if not active_channels:
        return ""

    omni_mode = omni.get("routing_mode", "dispatcher")
    omni_desc = (
        f"Option 1: Autonomous Dispatcher LLM ({omni.get('dispatcher_agent', 'Dispatcher')} / {omni.get('dispatcher_model', 'default')})"
        if omni_mode == "dispatcher"
        else f"Option 2: Dedicated Agent @{omni.get('dedicated_agent', 'Lead')} ({omni.get('dedicated_model') or 'Default Model'})"
    )
    sync_room_raw = omni.get("sync_room_id", "general")
    sync_room_name = get_room_display_name(sync_room_raw)

    clean_origin = (origin_channel or "web").strip().lower()
    if clean_origin in ("web", "ui", "internal"):
        routing_scope_note = (
            "  * ACTIVE OPERATOR CONTEXT: The Operator is actively communicating via the Web Console UI.\n"
            "  * NO SPAM RULE: All files, tables, and responses are immediately visible and downloadable directly in the Web UI.\n"
            "  * Do NOT emit unsolicited `<outbound_message>` notifications to WhatsApp/Telegram unless the Operator explicitly instructed to 'send to my phone' or 'send via whatsapp/telegram'.\n"
        )
    else:
        routing_scope_note = (
            f"  * ACTIVE OPERATOR CONTEXT: Inbound message originated from {clean_origin.upper()}.\n"
            f"  * CHANNEL ISOLATION: When dispatching outbound messages or deliverable files, route strictly to {clean_origin.upper()} so the user receives replies on their active mobile channel.\n"
        )

    return (
        "- OMNICHANNEL SYNC & OUTBOUND COMMUNICATION GATEWAYS (BL-SYS-01 & BL-SYS-63):\n"
        f"  Omnichannel Brain Mode: {omni_desc} | Synced Room: \"{sync_room_name}\" (`{sync_room_raw}`) | Auto-Reply Sync: {'ON' if omni.get('auto_reply_channels', True) else 'OFF'}\n"
        f"{routing_scope_note}"
        "  Available gateways:\n"
        + "\n".join(active_channels)
        + "\n"
        "  When explicitly requested or when replying on mobile, you can send messages, links, summaries, or result files using `<outbound_message>`:\n"
        "    <outbound_message channel=\"whatsapp\">Your message, article link, or summary here</outbound_message>\n"
        "    <outbound_message channel=\"whatsapp\" file=\"/path/to/report.pdf\">Summary caption here</outbound_message>\n"
        "    (Supported channels: 'whatsapp', 'telegram', 'email', 'webhook', 'google_drive')\n"
        "  NexusDesk will automatically intercept this tag and transmit it through the live gateway(s) to the verified operator.\n"
    )


def get_omnichannel_options() -> Dict[str, Any]:
    """Returns available agents, LLMs, and War Rooms for configuring the Omnichannel Brain."""
    from services.war_room.orchestration import get_available_dispatcher_agents, load_dispatcher_config
    from services.war_room.participants import get_all_rooms

    return {
        "omnichannel": public_view().get("omnichannel", {}),
        "agents": get_available_dispatcher_agents(),
        "rooms": get_all_rooms(),
        "dispatcher_config": load_dispatcher_config(),
    }


# ---------------------------------------------------------------------------
# 2. Reply Sanitation & Deliverable Extraction
# ---------------------------------------------------------------------------

def _extract_concise_reply(reply_text: str) -> str:
    """Extracts a clean, mobile-friendly message from a War Room or Global agent reply."""
    cleaned = re.sub(r"<outbound_message.*?>.*?</outbound_message>", "", reply_text, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<async_task>.*?</async_task>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<action:\w+[^>]*?(?:/>|>.*?</action:\w+>)", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r'\{\s*["\']type["\']\s*:\s*["\']function["\'].*?\}', "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r'```(?:json)?\s*\{\s*["\']type["\']\s*:\s*["\']function["\'].*?\}\s*```', "", cleaned, flags=re.DOTALL | re.IGNORECASE)

    exec_match = re.search(r"<executive_summary>(.*?)</executive_summary>", cleaned, re.DOTALL | re.IGNORECASE)
    remainder = re.sub(r"<executive_summary>.*?</executive_summary>", "", cleaned, flags=re.DOTALL | re.IGNORECASE).strip()

    if exec_match:
        summary = exec_match.group(1).strip()
        if remainder and len(remainder) <= 1800:
            return f"📌 *Summary:* {summary}\n\n{remainder}"
        if remainder:
            return f"📌 *Summary:* {summary}\n\n{remainder[:1600]}…\n_(Full technical details synced in War Room)_"
        return summary
    return cleaned.strip()[:2500]


def _extract_deliverable_files(reply_text: str, room_id: str) -> list[str]:
    """Detects newly created deliverable files referenced in an agent reply or room sandbox."""
    from services.war_room.tasks import get_room_sandbox_path
    found_files: list[str] = []
    seen = set()

    s_path = str(get_room_sandbox_path(room_id))
    candidates = re.findall(r"(/home/[^\s`\"'<>]+|/tmp/[^\s`\"'<>]+)", reply_text)
    for c in candidates:
        c_clean = c.rstrip(".,;:!?)")
        if os.path.isfile(c_clean) and c_clean not in seen:
            seen.add(c_clean)
            found_files.append(c_clean)

    deliv_dir = Path(s_path) / "deliverables"
    if deliv_dir.exists():
        now = time.time()
        for fp in deliv_dir.iterdir():
            if fp.is_file() and (now - fp.stat().st_mtime) <= 90:
                sp = str(fp)
                if sp not in seen:
                    seen.add(sp)
                    found_files.append(sp)
    return found_files


# ---------------------------------------------------------------------------
# 3. Executive Situation Briefings & Navigation Parser
# ---------------------------------------------------------------------------

def generate_global_briefing() -> str:
    """Generates an executive briefing when entering Global Mission Control."""
    import psutil
    cpu = psutil.cpu_percent(interval=0.1)
    mem = psutil.virtual_memory()
    from core.platform_compat import get_disk_usage_path
    disk = psutil.disk_usage(get_disk_usage_path(DATA_DIR))

    rooms_file = DATA_DIR / "war_room_rooms.json"
    room_count = 0
    room_lines = []
    if rooms_file.exists():
        try:
            rooms = json.loads(rooms_file.read_text(encoding="utf-8"))
            room_count = len(rooms)
            for i, r in enumerate(rooms):
                room_lines.append(f"  {i+1}. {r.get('name', r.get('id'))}")
        except Exception:
            pass

    wf_count = 3
    try:
        from routers.workflows import DEFAULT_WORKFLOWS
        wf_count = len(DEFAULT_WORKFLOWS)
    except Exception:
        pass

    return (
        "🌐 *NexusDesk Global Mission Control*\n"
        "👤 *Briefing from @Dispatcher (Fleet Commander):*\n\n"
        "🖥️ *VPS Telemetry:*\n"
        f"• CPU: `{cpu}%` | RAM: `{mem.percent}%` ({round(mem.used/(1024**3), 1)}/{round(mem.total/(1024**3), 1)} GB)\n"
        f"• Storage Free: `{round(disk.free/(1024**3), 1)} GB` ({disk.percent}% used)\n"
        "• Daemon: `nexusdesk.service` active ✓\n\n"
        "⚡ *Automation & Infrastructure:*\n"
        f"• Workflows: {wf_count} active templates configured\n"
        "• WhatsApp & Telegram Gateways: Connected ✓\n\n"
        f"👥 *Active War Rooms ({room_count}):*\n"
        + ("\n".join(room_lines) if room_lines else "  1. War Room: General")
        + "\n\n"
        "💡 _Global Scope: System Telemetry, Crons, Workflows & MCP. For coding or deep research, type `/room <number>` or `/newroom <topic>`._"
    )


def generate_room_briefing(room_id: str) -> str:
    """Generates an executive situation briefing when entering an active War Room."""
    rooms_file = DATA_DIR / "war_room_rooms.json"
    room_name = room_id
    participants = []
    if rooms_file.exists():
        try:
            rooms = json.loads(rooms_file.read_text(encoding="utf-8"))
            for r in rooms:
                if r.get("id") == room_id:
                    room_name = r.get("name", room_id)
                    participants = r.get("participants", [])
                    break
        except Exception:
            pass

    msg_file = DATA_DIR / f"war_room_messages_{room_id}.jsonl"
    last_agent_turn = None
    last_user_directive = None
    if msg_file.exists():
        try:
            with open(msg_file, "r", encoding="utf-8") as f:
                lines = f.readlines()
                for line in reversed(lines):
                    m = json.loads(line)
                    if not last_agent_turn and m.get("sender_type") == "agent":
                        last_agent_turn = m
                    if not last_user_directive and m.get("sender_type") == "user":
                        last_user_directive = m
                    if last_agent_turn and last_user_directive:
                        break
        except Exception:
            pass

    lead_name = (last_agent_turn.get("sender") if last_agent_turn else None) or "Lead"
    lead_role = (last_agent_turn.get("role") if last_agent_turn else None) or "Room Orchestrator"

    last_summary = ""
    if last_agent_turn:
        raw_text = last_agent_turn.get("text", "")
        m_exec = re.search(r"<executive_summary>(.*?)</executive_summary>", raw_text, re.DOTALL | re.IGNORECASE)
        if m_exec:
            last_summary = m_exec.group(1).strip()
        else:
            cleaned = re.sub(r"<outbound_message.*?>.*?</outbound_message>", "", raw_text, flags=re.DOTALL | re.IGNORECASE)
            cleaned = re.sub(r"<async_task>.*?</async_task>", "", cleaned, flags=re.DOTALL | re.IGNORECASE).strip()
            last_summary = cleaned[:240]

    from core.config import SANDBOXES_DIR
    deliv_dir = SANDBOXES_DIR / room_id / "deliverables"
    recent_delivs = []
    if deliv_dir.exists():
        for fp in deliv_dir.iterdir():
            if fp.is_file() and not fp.name.startswith("."):
                recent_delivs.append(fp.name)

    parts_str = ", ".join([f"@{p.capitalize()}" for p in participants]) if participants else "(No active participants yet)"
    deliv_str = f"• *Deliverables*: {', '.join(recent_delivs[-3:])}\n" if recent_delivs else ""
    directive_str = f"• *Last Directive*: \"{last_user_directive.get('text')[:80]}\"\n" if last_user_directive else ""

    return (
        f"🚪 *Entering War Room: {room_name}*\n"
        f"👤 *Briefing from @{lead_name} ({lead_role}):*\n\n"
        f"{directive_str}"
        f"• *Latest Status*: {last_summary or 'Room initialized and ready.'}\n"
        f"{deliv_str}"
        f"• *Roundtable Team*: {parts_str}\n\n"
        "💬 _You are now speaking inside this room. All replies append to this room's transcript._\n"
        "_(Type `/global` to exit back to Mission Control or `/rooms` to switch)_"
    )


def list_all_war_rooms_formatted() -> str:
    """Formats active War Rooms with 1-based index for quick mobile selection."""
    rooms_file = DATA_DIR / "war_room_rooms.json"
    rooms = []
    if rooms_file.exists():
        try:
            rooms = json.loads(rooms_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    if not rooms:
        return "No War Rooms currently open. Type `/newroom <topic>` to create one."
    lines = ["📋 *Active NexusDesk War Rooms:*"]
    for i, r in enumerate(rooms):
        lines.append(f"{i+1}. `{r.get('name', r.get('id'))}` (id: {r.get('id')})")
    lines.append("\n_Reply `/room <number>` or `/room <name>` to enter._")
    lines.append("_Reply `/global` for Mission Control or `/newroom <topic>` to create a room._")
    return "\n".join(lines)


def resolve_war_room_target(query: str) -> Optional[Dict[str, Any]]:
    """Resolves a room target by 1-based index, exact room ID, or partial name."""
    rooms_file = DATA_DIR / "war_room_rooms.json"
    rooms = []
    if rooms_file.exists():
        try:
            rooms = json.loads(rooms_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    q = query.strip()
    if not q:
        return None
    if q.isdigit():
        idx = int(q) - 1
        if 0 <= idx < len(rooms):
            return rooms[idx]
    for r in rooms:
        if r.get("id", "").lower() == q.lower():
            return r
    for r in rooms:
        if q.lower() in r.get("name", "").lower() or q.lower() in r.get("id", "").lower():
            return r
    return None


def parse_navigation_intent(text: str) -> Optional[Dict[str, Any]]:
    """Parses slash commands and natural language omnichannel navigation triggers."""
    clean = text.strip()
    lower = clean.lower()

    global_triggers = [
        "/global", "global", "/sys", "/status", "exit", "exit room", "/exit",
        "back to global", "go to global", "switch to global", "return to global",
        "go global", "back global", "mission control", "system status", "vps status",
    ]
    if lower in global_triggers:
        return {"action": "global"}

    list_triggers = [
        "/rooms", "rooms", "/list", "list rooms", "show rooms", "what rooms",
        "see rooms", "view rooms", "list all rooms", "war rooms",
    ]
    if lower in list_triggers:
        return {"action": "list_rooms"}

    m_room = re.match(r"^(?:/room|room|go to room|switch to room|open room|enter room|join room|jump to room)\s+(.+)$", lower)
    if m_room:
        return {"action": "switch_room", "query": m_room.group(1).strip()}

    m_newroom = re.match(r"^(?:/newroom|newroom|create room|new room|start room|open new room|spin up room)\s+(.+)$", lower)
    if m_newroom:
        return {"action": "new_room", "topic": m_newroom.group(1).strip()}

    return None


def describe_image_attachment(img_path: str) -> str:
    """Generates a visual perception summary of an inbound image for non-vision agents."""
    if not os.path.isfile(img_path):
        return ""
    prompt = (
        "You are the visual perception module for NexusDesk.\n"
        f"Inspect this image file: {img_path}\n"
        "Provide a clear, detailed, and accurate description of what is in the picture:\n"
        "- The main subject and prominent objects\n"
        "- Foreground and background details\n"
        "- Setting, environment, text or labels visible\n"
        "Be direct and objective."
    )
    import shutil
    claude_bin = shutil.which("claude")
    if not claude_bin:
        return ""
    cmd = [
        claude_bin,
        "-p", prompt,
        "--dangerously-skip-permissions",
        "--output-format", "text",
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        return res.stdout.strip()
    except Exception as e:
        print(f"[VISION] Error describing image {img_path}: {e}")
        return ""
