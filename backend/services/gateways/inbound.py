"""
NexusDesk Gateways Omnichannel Inbound Pipeline & Reply Mirroring
=================================================================
Part of NexusDesk Outbound Gateways Service (BL-SYS-01, BL-SYS-58, BL-SYS-60, BL-SYS-64).

Handles:
- Origin-aware outbound turn mirroring back to WhatsApp/Telegram/Google Drive
- Authorized operator verification for inbound directives
- Navigation commands (`/global`, `/rooms`, `/room`, `/newroom`)
- Global Mode orchestrator cascade & cron/workflow `<action:... />` tags
- War Room dispatch and Telegram `getUpdates` background polling
"""

import asyncio
import json
import os
import re
import time
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from services.gateways.briefings import (
    _extract_concise_reply,
    _extract_deliverable_files,
    describe_image_attachment,
    generate_global_briefing,
    generate_room_briefing,
    list_all_war_rooms_formatted,
    parse_navigation_intent,
    resolve_war_room_target,
)
from services.gateways.store import (
    _write,
    get_omnichannel_session,
    load_gateways,
    set_omnichannel_session,
)
from services.gateways.transports import get_room_display_name, send_outbound_from_agent


# ---------------------------------------------------------------------------
# 1. Outbound Turn Mirroring (War Room -> Origin Channel + Drive)
# ---------------------------------------------------------------------------

async def mirror_agent_turn_to_omnichannel(
    agent_name: str,
    agent_engine: str,
    reply_text: str,
    room_id: str,
    explicit_dispatched_channels: Optional[set] = None,
    origin_channel: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Mirrors an agent's War Room turn strictly back to the originating omnichannel
    gateway (and Google Drive for deliverables). Web-origin turns are never pushed.
    """
    if not origin_channel or origin_channel in ["web", "ui", "internal"]:
        return {"synced": False, "reason": "web_origin_not_mirrored"}

    all_cfg = load_gateways()
    omni = all_cfg.get("omnichannel", {})
    if not omni.get("enabled", True) or not omni.get("auto_reply_channels", True):
        return {"synced": False, "reason": "disabled"}

    sync_room = (omni.get("sync_room_id") or "general").strip()
    op_num = (all_cfg.get("whatsapp", {}).get("user_phone") or "").replace("+", "").replace(" ", "").replace("-", "")
    op_sess = get_omnichannel_session(op_num)
    active_op_room = op_sess.get("room_id") if op_sess.get("target") == "room" else sync_room

    if (room_id or "general").strip() != active_op_room and (room_id or "general").strip() != sync_room:
        return {"synced": False, "reason": "different_room"}

    explicit_set = explicit_dispatched_channels or set()
    concise_body = _extract_concise_reply(reply_text)
    if not concise_body:
        return {"synced": False, "reason": "empty_reply"}

    deliv_files = _extract_deliverable_files(reply_text, room_id) if omni.get("auto_send_deliverables", True) else []
    first_file = deliv_files[0] if deliv_files else None

    synced_channels = {}
    target_channels = [origin_channel] if origin_channel in ["whatsapp", "telegram", "email", "webhook"] else []
    for ch in target_channels:
        if ch in explicit_set:
            continue
        ch_cfg = all_cfg.get(ch, {})
        if not ch_cfg.get("enabled"):
            continue
        try:
            res = await asyncio.to_thread(
                send_outbound_from_agent,
                ch,
                concise_body,
                f"@{agent_name} [{agent_engine.upper()}]",
                room_id,
                None,
                first_file,
            )
            synced_channels[ch] = res.get("target", "ok")
        except Exception as e:
            synced_channels[ch] = f"error: {e}"

    gd_cfg = all_cfg.get("google_drive", {})
    if gd_cfg.get("enabled") and first_file and "google_drive" not in explicit_set:
        try:
            room_label = get_room_display_name(room_id)
            gd_res = await asyncio.to_thread(
                send_outbound_from_agent,
                "google_drive",
                f"Deliverable from @{agent_name} in [{room_label}]",
                agent_name,
                room_id,
                None,
                first_file,
            )
            synced_channels["google_drive"] = gd_res.get("target", "ok")
        except Exception as e:
            synced_channels["google_drive"] = f"error: {e}"

    return {"synced": bool(synced_channels), "channels": synced_channels}


# ---------------------------------------------------------------------------
# 2. Inbound Verification, Navigation & Global Mode Helpers
# ---------------------------------------------------------------------------

def _verify_inbound_operator(ch: str, sender_id: str, all_cfg: Dict[str, Any]) -> Tuple[bool, str, Optional[str]]:
    """Checks strict operator identity per channel. Returns `(ok, clean_sender, rejection_reason)`."""
    strict_global = all_cfg.get("omnichannel", {}).get("strict_operator_only", True)
    clean_sender = (sender_id or "").strip()

    if ch == "whatsapp":
        wa = all_cfg.get("whatsapp", {})
        clean_sender = clean_sender.replace("+", "").replace(" ", "").replace("-", "")
        auth_phone = (
            wa.get("user_phone") or wa.get("recipient_phone") or wa.get("qr_paired_number") or ""
        ).replace("+", "").replace(" ", "").replace("-", "")
        if (strict_global or wa.get("only_user_number", True)) and auth_phone and clean_sender != auth_phone:
            print(f"[OMNICHANNEL:WHATSAPP] REJECTED unauthorized sender +{clean_sender} (Authorized: +{auth_phone})")
            return False, clean_sender, "unauthorized_whatsapp_number"
    elif ch == "telegram":
        tg = all_cfg.get("telegram", {})
        auth_chat = str(tg.get("chat_id") or "").strip()
        if (strict_global or tg.get("only_user_chat_id", True)) and auth_chat and clean_sender != auth_chat:
            print(f"[OMNICHANNEL:TELEGRAM] REJECTED unauthorized chat_id {clean_sender} (Authorized: {auth_chat})")
            return False, clean_sender, "unauthorized_telegram_chat_id"
    elif ch == "email":
        em = all_cfg.get("email", {})
        clean_sender = clean_sender.lower()
        auth_email = (em.get("to_addr") or "").strip().lower()
        if (strict_global or em.get("only_user_email", True)) and auth_email:
            if auth_email not in clean_sender and clean_sender != auth_email:
                print(f"[OMNICHANNEL:EMAIL] REJECTED unauthorized email {clean_sender} (Authorized: {auth_email})")
                return False, clean_sender, "unauthorized_email"

    return True, clean_sender, None


async def _handle_navigation_intent(
    nav_intent: Dict[str, Any],
    ch: str,
    sender_clean: str,
) -> Dict[str, Any]:
    """Executes `/global`, `/rooms`, `/room`, or `/newroom` navigation intents."""
    from core.config import broadcast_event
    from services.war_room.participants import get_all_rooms, save_rooms

    action = nav_intent.get("action")
    if action == "global":
        set_omnichannel_session(sender_clean, "global")
        briefing = generate_global_briefing()
        try:
            await asyncio.to_thread(send_outbound_from_agent, ch, briefing, "NexusDesk")
        except Exception as e:
            print(f"[OMNICHANNEL] Error sending global briefing: {e}")
        return {"status": "switched_context", "context": "global", "briefing_sent": True}

    if action == "list_rooms":
        rooms_list = list_all_war_rooms_formatted()
        try:
            await asyncio.to_thread(send_outbound_from_agent, ch, rooms_list, "NexusDesk")
        except Exception as e:
            print(f"[OMNICHANNEL] Error sending rooms list: {e}")
        return {"status": "rooms_listed"}

    if action == "switch_room":
        query = nav_intent.get("query", "")
        matched = resolve_war_room_target(query)
        if not matched:
            err_msg = f"❌ Could not find War Room matching '{query}'.\nType `/rooms` to view all active rooms."
            await asyncio.to_thread(send_outbound_from_agent, ch, err_msg, "NexusDesk")
            return {"status": "error", "reason": "room_not_found"}

        target_rid = matched.get("id")
        set_omnichannel_session(sender_clean, "room", target_rid)
        room_briefing = generate_room_briefing(target_rid)
        try:
            await asyncio.to_thread(send_outbound_from_agent, ch, room_briefing, "NexusDesk")
        except Exception as e:
            print(f"[OMNICHANNEL] Error sending room briefing: {e}")
        return {"status": "switched_context", "context": "room", "room_id": target_rid}

    # action == "new_room"
    topic = nav_intent.get("topic", "").strip()
    if not topic:
        await asyncio.to_thread(
            send_outbound_from_agent, ch, "Please specify a topic for the new room (e.g. `/newroom Competitor Audit`)", "NexusDesk"
        )
        return {"status": "error", "reason": "empty_topic"}

    from services.war_room.tasks import get_room_sandbox_path
    all_rooms = get_all_rooms()
    new_rid = f"room_{uuid.uuid4().hex[:8]}"
    new_room_obj = {
        "id": new_rid,
        "name": topic,
        "topic": topic,
        "type": "warroom",
        "created_at": time.time(),
        "is_default": False,
        "participants": ["solaris", "claude", "codex", "agy"],
    }
    all_rooms.append(new_room_obj)
    save_rooms(all_rooms)
    get_room_sandbox_path(new_rid)
    await broadcast_event("war_room_room_created", new_room_obj)

    set_omnichannel_session(sender_clean, "room", new_rid)
    created_briefing = (
        "✨ *New War Room Created!*\n"
        f"🏷️ *Room*: {topic} (`{new_rid}`)\n"
        "👥 *Team Assembled*: Active Fleet Participants\n\n"
        "💬 _You are now in this room. What is our first directive or research objective?_"
    )
    try:
        await asyncio.to_thread(send_outbound_from_agent, ch, created_briefing, "NexusDesk")
    except Exception as e:
        print(f"[OMNICHANNEL] Error sending new room briefing: {e}")
    return {"status": "created_room", "room_id": new_rid}


def _execute_global_action_tags(
    raw_ans: str,
    clean_text: str,
    cron_file: Path,
    wf_file: Path,
    base_ctx: Dict[str, Any],
    inst_key: str,
    active_wfs: List[Dict[str, Any]],
) -> Tuple[List[str], List[Dict[str, Any]]]:
    """
    Executes synchronous cron/workflow action tags emitted in Global Mode.
    Returns `(action_receipts, async_workflow_triggers_to_start)`.
    """
    from core.config import backup_file, set_instance_perms

    action_receipts: List[str] = []
    workflows_to_start: List[Dict[str, Any]] = []

    def _parse_attrs(attr_str: str) -> Dict[str, str]:
        return {m.group(1).lower(): m.group(2) for m in re.finditer(r'(\w+)\s*=\s*["\']([^"\']*)["\']', attr_str)}

    for m in re.finditer(r"<action:(\w+)([^>]*?)(?:/>|>(.*?)</action:\1>)", raw_ans, re.DOTALL | re.IGNORECASE):
        act_type = m.group(1).lower().strip()
        attrs = _parse_attrs(m.group(2) or "")
        try:
            if act_type == "cron_create":
                c_name = attrs.get("name") or "Global Scheduled Task"
                c_sched = attrs.get("schedule") or "0 22 * * *"
                c_prompt = attrs.get("prompt") or attrs.get("task") or clean_text
                cron_file.parent.mkdir(parents=True, exist_ok=True)
                data = {"jobs": []}
                if cron_file.exists():
                    backup_file(cron_file)
                    data = json.loads(cron_file.read_text(encoding="utf-8"))
                job_id = str(uuid.uuid4())[:12]
                data.setdefault("jobs", []).append({
                    "id": job_id,
                    "name": c_name,
                    "prompt": c_prompt,
                    "enabled": True,
                    "target_type": "prompt",
                    "workflow_id": None,
                    "schedule": {"kind": "cron", "expr": c_sched, "display": c_sched},
                    "schedule_display": c_sched,
                    "created_at": datetime.now().isoformat(),
                    "last_status": "scheduled",
                    "workdir": str(base_ctx["workspace"] / "orchestrator"),
                })
                data["updated_at"] = datetime.now().isoformat()
                cron_file.write_text(json.dumps(data, indent=2), encoding="utf-8")
                set_instance_perms(cron_file, inst_key)
                action_receipts.append(f"✅ *Cron Created*: `{c_name}` (ID: `{job_id}` • Schedule: `{c_sched}`)")

            elif act_type == "cron_toggle":
                jid = attrs.get("id", "").strip()
                if jid and cron_file.exists():
                    backup_file(cron_file)
                    data = json.loads(cron_file.read_text(encoding="utf-8"))
                    for j in data.get("jobs", []):
                        if j.get("id") == jid:
                            j["enabled"] = not j.get("enabled", True)
                            data["updated_at"] = datetime.now().isoformat()
                            cron_file.write_text(json.dumps(data, indent=2), encoding="utf-8")
                            set_instance_perms(cron_file, inst_key)
                            action_receipts.append(f"✅ *Cron Toggled*: `{jid}` -> Enabled: `{j['enabled']}`")
                            break

            elif act_type == "cron_delete":
                jid = attrs.get("id", "").strip()
                if jid and cron_file.exists():
                    backup_file(cron_file)
                    data = json.loads(cron_file.read_text(encoding="utf-8"))
                    before_c = len(data.get("jobs", []))
                    data["jobs"] = [j for j in data.get("jobs", []) if j.get("id") != jid]
                    if len(data["jobs"]) < before_c:
                        data["updated_at"] = datetime.now().isoformat()
                        cron_file.write_text(json.dumps(data, indent=2), encoding="utf-8")
                        set_instance_perms(cron_file, inst_key)
                        action_receipts.append(f"🗑️ *Cron Deleted*: `{jid}`")

            elif act_type == "workflow_trigger":
                wf_id = attrs.get("id", "").strip()
                target_wf = next(
                    (w for w in active_wfs if w.get("id") == wf_id or w.get("name", "").lower() == wf_id.lower()),
                    None,
                )
                if target_wf:
                    workflows_to_start.append(target_wf)

            elif act_type == "workflow_create":
                w_name = attrs.get("name") or "Custom Global Workflow"
                w_desc = attrs.get("description") or clean_text
                raw_steps = attrs.get("steps") or "Lead:Execute primary objective"
                steps_list = []
                for idx, part in enumerate(raw_steps.split("|"), start=1):
                    ag_name, act_str = part.split(":", 1) if ":" in part else ("Lead", part)
                    steps_list.append({"order": idx, "agent": ag_name.strip(), "action": act_str.strip()})
                wf_data = {"workflows": list(active_wfs)}
                if wf_file.exists():
                    backup_file(wf_file)
                    try:
                        wf_data = json.loads(wf_file.read_text(encoding="utf-8"))
                    except Exception:
                        pass
                new_wf_id = f"wf_{int(time.time())}"
                wf_data.setdefault("workflows", []).append({
                    "id": new_wf_id,
                    "name": w_name,
                    "description": w_desc,
                    "steps": steps_list,
                })
                wf_file.write_text(json.dumps(wf_data, indent=2), encoding="utf-8")
                set_instance_perms(wf_file, inst_key)
                action_receipts.append(f"✅ *Workflow Created*: `{w_name}` (ID: `{new_wf_id}` • {len(steps_list)} steps)")
        except Exception as act_ex:
            action_receipts.append(f"⚠️ *Action Error ({act_type})*: {act_ex}")

    return action_receipts, workflows_to_start


async def _handle_global_mode_inbound(ch: str, clean_text: str) -> Dict[str, Any]:
    """Handles inbound directives when the operator session is in Global Mission Control mode."""
    from core.config import discover_instances, get_engine_models_catalog, get_instance_user_context
    from routers.workflows import DEFAULT_WORKFLOWS, workflow_runner
    from services.cli_executor import run_agent_cli
    from services.native_agent.spawner import list_native_agents

    base_ctx = get_instance_user_context(None)
    inst_key = base_ctx["key"]
    cron_file = base_ctx["home"] / "cron" / "jobs.json"
    wf_file = base_ctx["workspace"] / "workflows.json"

    active_crons = []
    if cron_file.exists():
        try:
            active_crons = json.loads(cron_file.read_text(encoding="utf-8")).get("jobs", [])
        except Exception:
            pass
    crons_summary = "\n".join(
        f"- ID: `{j.get('id')}` | Name: {j.get('name')} | Schedule: `{j.get('schedule_display') or j.get('schedule', {}).get('expr')}` | Enabled: {j.get('enabled', True)}"
        for j in active_crons
    ) or "(No custom cron jobs configured yet)"

    active_wfs = list(DEFAULT_WORKFLOWS)
    if wf_file.exists():
        try:
            active_wfs = json.loads(wf_file.read_text(encoding="utf-8")).get("workflows", DEFAULT_WORKFLOWS)
        except Exception:
            pass
    wfs_summary = "\n".join(
        f"- ID: `{w.get('id')}` | Name: {w.get('name')} ({len(w.get('steps', []))} steps)"
        for w in active_wfs
    )

    engine_defaults = get_engine_models_catalog().get("defaults", {})
    cfg = load_gateways()
    omni = cfg.get("omnichannel", {})
    preferred_agent = (omni.get("dedicated_agent") or "").strip()
    preferred_model = omni.get("dedicated_model") or omni.get("dispatcher_model") or ""

    # Build candidate pool dynamically from deployed Native Agents + discovered host CLI instances
    candidate_pool = []
    for na in list_native_agents(include_secrets=False):
        if na.get("enabled", True):
            na_name = na.get("name") or na.get("id") or "NativeAgent"
            candidate_pool.append({
                "name": na_name,
                "engine": "native",
                "model": na.get("model") or "default",
                "fleet": na.get("fleet") or inst_key,
                "intro": f"🌐 *[Global Mission Control]*\n👤 *@{na_name}* _(Fleet Commander via Native Engine)_",
            })

    for ikey, idata in discover_instances().items():
        eng = idata.get("engine") or "hermes"
        disp_name = idata.get("label") or ikey
        candidate_pool.append({
            "name": disp_name,
            "engine": eng,
            "model": engine_defaults.get(eng, "default"),
            "fleet": ikey,
            "intro": f"🌐 *[Global Mission Control]*\n👤 *@{disp_name}* _(Fleet Commander via {eng.capitalize()})_",
        })

    if not candidate_pool:
        candidate_pool.append({
            "name": preferred_agent or "Dispatcher",
            "engine": "hermes",
            "model": preferred_model or engine_defaults.get("hermes", "default"),
            "fleet": inst_key,
            "intro": f"🌐 *[Global Mission Control]*\n👤 *@{preferred_agent or 'Dispatcher'}*",
        })

    cascade = []
    if preferred_agent:
        for cand in candidate_pool:
            if cand["name"].lower() == preferred_agent.lower():
                c_copy = dict(cand)
                if preferred_model:
                    c_copy["model"] = preferred_model
                cascade.append(c_copy)
                break
    for cand in candidate_pool:
        if not any(c["name"].lower() == cand["name"].lower() for c in cascade):
            cascade.append(dict(cand))

    executed_agent = cascade[0]
    raw_ans = ""
    last_err = None

    for cand in cascade:
        cand_ctx = get_instance_user_context(cand["fleet"])
        global_prompt = (
            f"You are {cand['name']}, operating as the Global Mission Control Orchestrator for NexusDesk.\n"
            f"The Operator sent this directive from {ch.capitalize()}:\n\n"
            f"\"{clean_text}\"\n\n"
            "### 1. STRICT OPERATIONAL SCOPE BOUNDARY (BL-SYS-64):\n"
            "- In Global Mode (`/global`), you ONLY handle:\n"
            "  1) System & Host Telemetry / Service Health\n"
            "  2) Cron Jobs (Listing, scheduling, toggling, triggering, deleting)\n"
            "  3) Workflows (Viewing status, creating or triggering multi-agent DAG workflows)\n"
            "  4) MCP Servers & Tooling inspection\n"
            "- WORKFLOW & CRON CREATION DIRECTIVE: If the Operator asks to create, build, or schedule a workflow or automation pipeline (even if the topic involves research, reminders, scraping, or coding steps), this IS within your Global operational scope via `<action:workflow_create ...>` or `<action:cron_create ...>`. Create it directly without refusing or claiming it is out of scope!\n"
            "- OUT-OF-SCOPE REFUSAL RULE: ONLY refuse when the Operator asks you directly to execute non-automation manual work yourself in Global Mode (e.g. \"Write the script now\", \"Research topic X directly\", \"Debug this file right now\"). In that case, do NOT emit `<action:workflow_create ...>` or `<action:cron_create ...>`; simply advise the Operator to switch to a War Room using `/room general` or `/newroom <TopicName>`."
            "### 2. LIVE SYSTEM STATE:\n"
            f"- Live Server Hardware Time: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')} (UTC: {datetime.now(timezone.utc).strftime('%H:%M:%S UTC')})\n"
            f"- Active Cron Jobs (`{inst_key}`):\n{crons_summary}\n\n"
            f"- Configured Workflows:\n{wfs_summary}\n\n"
            "### 3. DETERMINISTIC OPERATIONAL ACTION TAGS:\n"
            "- Do NOT output raw JSON function calls (`{\"type\": \"function\", ...}`).\n"
            "- Note on Timezones: Server runs in UTC (`0 22 * * *` UTC = 05:00 AM UTC+7).\n"
            "- When the Operator asks you to create/schedule a recurring task, reminder, or wake-up call, include this exact tag in your response so the gateway executes it deterministically:\n"
            "  `<action:cron_create name=\"Job Name\" schedule=\"0 22 * * *\" prompt=\"Detailed instruction for the scheduled run\" />`\n"
            "- To toggle a cron job: `<action:cron_toggle id=\"job_id\" />`\n"
            "- To delete a cron job: `<action:cron_delete id=\"job_id\" />`\n"
            "- To trigger a workflow now: `<action:workflow_trigger id=\"workflow_id\" />`\n"
            "- To create a new multi-agent workflow: `<action:workflow_create name=\"Workflow Name\" description=\"Desc\" steps=\"Agent1:Step 1|Agent2:Step 2\" />`\n\n"
            "### 4. RESPONSE FORMAT:\n"
            f"Start with `<executive_summary>1-2 concise sentences introducing yourself ({cand['name']}) and stating what you did or your scope advisory</executive_summary>`, followed by concise mobile-friendly details and any required `<action:... />` tags."
        )
        try:
            ans, err = await run_agent_cli(
                agent_name=cand["name"],
                agent_engine=cand["engine"],
                agent_model=cand["model"],
                prompt=global_prompt,
                ctx=cand_ctx,
                workspace_dir=str(cand_ctx.get("workspace", base_ctx["workspace"])),
                session_name=f"nexusdesk_global_{cand['name'].lower()}",
                timeout_seconds=45.0,
                soft_timeout_seconds=35.0,
            )
            if not err and ans and ans.strip():
                raw_ans = ans
                executed_agent = cand
                last_err = None
                break
            last_err = err or "Empty response"
            print(f"[OMNICHANNEL:GLOBAL] Candidate {cand['name']} ({cand['engine']}) failed: {last_err}. Cascading...")
        except Exception as ex:
            last_err = str(ex)
            print(f"[OMNICHANNEL:GLOBAL] Exception on {cand['name']} ({cand['engine']}): {ex}. Cascading...")

    if not raw_ans:
        err_msg = f"⚠️ All Global Orchestrator engines failed. Last error: {last_err}"
        await asyncio.to_thread(send_outbound_from_agent, ch, f"{executed_agent['intro']}\n\n{err_msg}", executed_agent["name"])
        return {"status": "error", "reason": str(last_err)}

    action_receipts, wfs_to_start = _execute_global_action_tags(
        raw_ans, clean_text, cron_file, wf_file, base_ctx, inst_key, active_wfs
    )
    for target_wf in wfs_to_start:
        try:
            run_id = await workflow_runner.start_workflow(target_wf, trigger_source="omnichannel_global", inst_key=inst_key)
            action_receipts.append(f"🚀 *Workflow Triggered*: `{target_wf.get('name')}` (Run ID: `{run_id}`)")
        except Exception as wex:
            action_receipts.append(f"⚠️ *Workflow Trigger Error*: {wex}")

    concise_ans = _extract_concise_reply(raw_ans)
    receipts_block = ("\n\n" + "\n".join(action_receipts)) if action_receipts else ""
    final_outbound = f"{executed_agent['intro']}\n\n{concise_ans}{receipts_block}"

    await asyncio.to_thread(send_outbound_from_agent, ch, final_outbound, executed_agent["name"])
    return {
        "status": "global_executed",
        "agent": executed_agent["name"],
        "engine": executed_agent["engine"],
        "actions_executed": action_receipts,
    }


# ---------------------------------------------------------------------------
# 3. Unified Inbound Entrypoint & Telegram Long-Polling Watcher
# ---------------------------------------------------------------------------

async def process_omnichannel_inbound(
    channel: str,
    sender_id: str,
    text: str,
    sender_label: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Unified Omnichannel Inbound Pipeline (WhatsApp, Telegram, Email, Webhook).
    Enforces strict operator verification, handles Global/Room navigation, executes
    Global Mode operations, or dispatches into the bound War Room.
    """
    from core.config import broadcast_event
    from routers.war_room import _war_room_chat_impl
    from schemas.models import WarRoomChatRequest
    from services.war_room.execution import append_war_room_message
    from services.war_room.orchestration import load_dispatcher_config
    from services.war_room.participants import get_all_rooms, get_room_participants, resolve_participant, save_rooms

    all_cfg = load_gateways()
    omni = all_cfg.get("omnichannel", {})
    ch = channel.lower().strip()
    clean_text = (text or "").strip()
    if not clean_text:
        return {"status": "ignored", "reason": "empty_text"}

    ok, sender_clean, reject_reason = _verify_inbound_operator(ch, sender_id, all_cfg)
    if not ok:
        return {"status": "rejected", "reason": reject_reason}

    current_session = get_omnichannel_session(sender_clean)
    nav_intent = parse_navigation_intent(clean_text)
    if nav_intent:
        return await _handle_navigation_intent(nav_intent, ch, sender_clean)

    if current_session.get("target") == "global":
        return await _handle_global_mode_inbound(ch, clean_text)

    room_id = current_session.get("room_id") or (omni.get("sync_room_id") or "general").strip() or "general"
    rooms = get_all_rooms()
    matched_room = next((r for r in rooms if r.get("id") == room_id), None)
    if not matched_room and rooms:
        room_id = rooms[0].get("id", "general")
        matched_room = rooms[0]

    dispatch_message = clean_text
    file_match = re.search(r"\[Attached File:\s*([^\]]+)\]", clean_text)
    if file_match:
        att_path = file_match.group(1).strip()
        if os.path.splitext(att_path)[1].lower() in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
            print(f"[OMNICHANNEL:VISION] Generating visual perception description for {att_path}...")
            v_desc = await asyncio.to_thread(describe_image_attachment, att_path)
            if v_desc:
                dispatch_message = f"{clean_text}\n\n### 👁️ Visual Perception Analysis of Attached Image\n{v_desc}"

    routing_mode = omni.get("routing_mode", "dispatcher")
    channel_badge = {
        "whatsapp": "💬 WhatsApp",
        "telegram": "✈️ Telegram",
        "email": "✉️ Email",
        "webhook": "🔗 Webhook",
    }.get(ch, f"📡 {ch.upper()}")

    user_msg_entry = {
        "id": str(uuid.uuid4()),
        "room_id": room_id,
        "sender": sender_label or f"Operator ({ch.capitalize()})",
        "sender_type": "user",
        "text": f"[{channel_badge}] {clean_text}",
        "engine": "human",
        "color": "#10b981",
        "channel": ch,
        "timestamp": time.time(),
    }
    append_war_room_message(user_msg_entry, room_id=room_id)
    await broadcast_event("war_room_message", user_msg_entry)

    if not omni.get("enabled", True):
        return {"status": "logged_only", "room_id": room_id, "reason": "omnichannel_brain_disabled"}

    if routing_mode == "dedicated":
        ded_agent = (omni.get("dedicated_agent") or "").strip()
        ded_model = (omni.get("dedicated_model") or "").strip()
        participants = get_room_participants(room_id)
        if ded_agent and not resolve_participant(ded_agent, participants) and matched_room:
            cur_p = list(matched_room.get("participants") or [])
            if ded_agent.lower() not in [x.lower() for x in cur_p]:
                cur_p.append(ded_agent.lower())
                matched_room["participants"] = cur_p
                save_rooms(rooms)
        if ded_model and matched_room:
            if "model_overrides" not in matched_room or not isinstance(matched_room["model_overrides"], dict):
                matched_room["model_overrides"] = {}
            matched_room["model_overrides"][ded_agent.lower()] = ded_model
            save_rooms(rooms)
        if f"@{ded_agent.lower()}" not in clean_text.lower():
            dispatch_message = f"@{ded_agent} {clean_text}"
        route_info = f"Option 2 (Dedicated Agent: @{ded_agent}{f' • {ded_model}' if ded_model else ''})"
    else:
        dc = load_dispatcher_config()
        disp_agent = dc.get("llm_agent_name", "Dispatcher")
        disp_model = dc.get("llm_agent_model") or dc.get("llm_model", "gemini-2.5-flash")
        route_info = f"Option 1 (Dispatcher Rules: @{disp_agent} • {disp_model})"

    chat_req = WarRoomChatRequest(
        message=dispatch_message,
        room_id=room_id,
        max_turns=2 if routing_mode == "dispatcher" else 1,
        handoff_enabled=(routing_mode == "dispatcher"),
        skip_user_echo=True,
        origin_channel=ch,
    )

    async def _run_omnichannel_turn():
        try:
            await _war_room_chat_impl(chat_req, request=None)
        except Exception as ex:
            print(f"[OMNICHANNEL] Execution error for {ch} inbound: {ex}")

    asyncio.create_task(_run_omnichannel_turn())
    return {
        "status": "dispatched",
        "channel": ch,
        "room_id": room_id,
        "routing_mode": routing_mode,
        "route_info": route_info,
    }


async def telegram_inbound_watcher() -> None:
    """Long-polling watcher for Telegram Bot `getUpdates` routing operator commands into Omnichannel."""
    await asyncio.sleep(4)
    offset = 0
    while True:
        try:
            all_cfg = load_gateways()
            tg = all_cfg.get("telegram", {})
            omni = all_cfg.get("omnichannel", {})
            if not tg.get("enabled") or not tg.get("bot_token") or not omni.get("enabled", True):
                await asyncio.sleep(8)
                continue

            token = tg["bot_token"].strip()
            if not offset and tg.get("last_update_id"):
                offset = int(tg["last_update_id"]) + 1

            url = f"https://api.telegram.org/bot{token}/getUpdates?timeout=15"
            if offset:
                url += f"&offset={offset}"

            def _fetch_updates(u: str):
                req = urllib.request.Request(u)
                with urllib.request.urlopen(req, timeout=20) as resp:
                    return json.loads(resp.read().decode() or "{}")

            data = await asyncio.to_thread(_fetch_updates, url)
            if data.get("ok") and isinstance(data.get("result"), list):
                for upd in data["result"]:
                    uid = upd.get("update_id", 0)
                    if uid >= offset:
                        offset = uid + 1
                    msg = upd.get("message") or upd.get("edited_message") or {}
                    chat_id = str((msg.get("chat") or {}).get("id") or "")
                    text = (msg.get("text") or msg.get("caption") or "").strip()
                    if chat_id and text:
                        await process_omnichannel_inbound("telegram", chat_id, text, sender_label="Operator (Telegram)")
                if data["result"]:
                    try:
                        cfg_now = load_gateways()
                        cfg_now["telegram"]["last_update_id"] = offset - 1
                        _write(cfg_now)
                    except Exception:
                        pass
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(10)
        await asyncio.sleep(2)
