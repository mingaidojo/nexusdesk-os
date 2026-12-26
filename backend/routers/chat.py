import os
import time
import json
import re
import uuid
import asyncio
import subprocess
import shutil
from pathlib import Path
from typing import Optional, List, Dict, Any
import yaml
from fastapi import APIRouter, Request, Query, WebSocket, WebSocketDisconnect, UploadFile, File, Form, HTTPException
from fastapi.responses import FileResponse
from core.config import (
    resolve_instance_key,
    get_instance_user_context,
    safe_path_exists,
    broadcast_event,
    chat_history,
    connected_websockets,
    verify_token,
    verify_session_token,
    SESSION_COOKIE_NAME,
    is_auth_enabled,
    set_instance_perms,
    NEXUSDESK_AUTH_ENABLED,
    resolve_fleet_primary_engine,
    get_engine_active_model,
    get_agent_override_model,
    normalize_agy_model_slug,
    AGENT_SUBPROCESS_TIMEOUT,
    SHARED_ROOT,
    SANDBOXES_DIR,
    UPLOADS_DIR as SHARED_UPLOADS_DIR,
    discover_instances,
    get_default_instance_key,
    get_user_home_dir,
)
from services.war_room.reminders import parse_natural_timeout_directive
from services.cli_executor import run_agent_cli, find_engine_binary, kill_room_agent_proc
from schemas.models import ChatRequest, ChatClearRequest, AgentShoutRequest

router = APIRouter(tags=["chat_simulation"])
ACTIVE_DIRECT_CHAT_TASKS: Dict[str, set] = {}

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
SANDBOX_BASE_DIR = SANDBOXES_DIR
try:
    SHARED_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
except Exception:
    pass

# BL-CHAT-31 & BL-WAR-10: Multi-File Batch Upload & Storage Quota Guardrails
MAX_BATCH_FILES = 5                    # Max 5 files per message batch
MAX_UPLOAD_SIZE = 100 * 1024 * 1024    # 100 MB max per individual file
MAX_BATCH_TOTAL_SIZE = 250 * 1024 * 1024  # 250 MB max total batch payload per message
UPLOAD_TTL_SECONDS = 14 * 86400        # 14 days retention window

# Any file extension is allowed in chat and warroom (no whitelist restriction)
BLOCKED_UPLOAD_EXTS = set()

def cleanup_stale_uploads():
    """Purge files older than 14 days from uploads storage."""
    now = time.time()
    for d in (UPLOADS_DIR, SHARED_UPLOADS_DIR):
        if not d.exists():
            continue
        try:
            for f in d.iterdir():
                if f.is_file() and (now - f.stat().st_mtime > UPLOAD_TTL_SECONDS):
                    try:
                        f.unlink()
                    except Exception:
                        pass
        except Exception as e:
            print(f"[CHAT_UPLOAD] Error running cleanup in {d}: {e}")

@router.post("/api/chat/upload")
async def upload_chat_file(
    file: Optional[UploadFile] = File(None),
    files: Optional[List[UploadFile]] = File(None),
    room_id: Optional[str] = Form(None)
):
    cleanup_stale_uploads()

    incoming: List[UploadFile] = []
    if files:
        incoming.extend([f for f in files if f and f.filename])
    if file and file.filename and file not in incoming:
        incoming.append(file)

    if not incoming:
        raise HTTPException(status_code=400, detail="No file(s) provided for upload.")

    if len(incoming) > MAX_BATCH_FILES:
        raise HTTPException(
            status_code=400,
            detail=f"Batch upload limit exceeded: maximum {MAX_BATCH_FILES} files per message (received {len(incoming)})."
        )

    total_batch_bytes = 0
    validated_payloads: List[Dict[str, Any]] = []

    for up in incoming:
        original_name = Path(up.filename).name
        ext = Path(original_name).suffix.lower()

        # Any file type allowed without restriction
        if BLOCKED_UPLOAD_EXTS and ext in BLOCKED_UPLOAD_EXTS:
            raise HTTPException(
                status_code=400,
                detail=f"File '{original_name}' extension {ext} is blocked."
            )

        contents = await up.read()
        f_size = len(contents)
        if f_size > MAX_UPLOAD_SIZE:
            raise HTTPException(
                status_code=400,
                detail=f"File '{original_name}' ({round(f_size / (1024 * 1024), 2)} MB) exceeds maximum per-file limit ({round(MAX_UPLOAD_SIZE / (1024 * 1024))} MB)."
            )

        total_batch_bytes += f_size
        if total_batch_bytes > MAX_BATCH_TOTAL_SIZE:
            raise HTTPException(
                status_code=400,
                detail=f"Total batch payload ({round(total_batch_bytes / (1024 * 1024), 2)} MB) exceeds maximum batch limit ({round(MAX_BATCH_TOTAL_SIZE / (1024 * 1024))} MB)."
            )

        validated_payloads.append({
            "original_name": original_name,
            "ext": ext,
            "contents": contents,
            "size": f_size
        })

    # Determine shared destination directory so all multi-user CLI/Hermes agents have read access
    safe_rid = re.sub(r'[^a-zA-Z0-9_\-]', '_', (room_id or "").strip()) if room_id else ""
    if safe_rid:
        shared_dest_dir = SANDBOX_BASE_DIR / safe_rid / "scratch"
    else:
        shared_dest_dir = SHARED_UPLOADS_DIR
    try:
        shared_dest_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(shared_dest_dir, 0o777)
    except Exception:
        pass

    uploaded_records: List[Dict[str, Any]] = []
    ts_prefix = int(time.time())

    for idx, item in enumerate(validated_payloads):
        original_name = item["original_name"]
        ext = item["ext"]
        contents = item["contents"]
        clean_fname = re.sub(r'[^a-zA-Z0-9._\-]', '_', original_name)
        stored_name = f"{ts_prefix}_{idx + 1}_{clean_fname}" if len(validated_payloads) > 1 else f"{ts_prefix}_{clean_fname}"

        target_path = UPLOADS_DIR / stored_name
        with open(target_path, "wb") as f:
            f.write(contents)

        # Also mirror into SHARED_ROOT so cross-fleet agents can read it directly AND BL-FILE-12 Quick-View can preview it
        shared_file_path = shared_dest_dir / stored_name
        local_agent_path = str(target_path)
        try:
            with open(shared_file_path, "wb") as sf:
                sf.write(contents)
            os.chmod(shared_file_path, 0o666)
            local_agent_path = str(shared_file_path)
        except Exception:
            pass

        download_url = f"/api/chat/files/{stored_name}"
        is_image = ext in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}

        uploaded_records.append({
            "filename": original_name,
            "stored_name": stored_name,
            "url": download_url,
            "is_image": is_image,
            "size": item["size"],
            "local_path": local_agent_path
        })

    first = uploaded_records[0]
    return {
        "status": "uploaded",
        "count": len(uploaded_records),
        "total_size": total_batch_bytes,
        "files": uploaded_records,
        # Top-level single-file fields for backward compatibility
        "filename": first["filename"],
        "stored_name": first["stored_name"],
        "url": first["url"],
        "is_image": first["is_image"],
        "size": first["size"],
        "local_path": first["local_path"]
    }

@router.get("/api/chat/files/{filename}")
async def get_uploaded_chat_file(filename: str):
    safe_name = Path(filename).name
    file_path = UPLOADS_DIR / safe_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(file_path, filename=safe_name)

@router.post("/api/simulation/shout")
async def trigger_agent_shout(req: AgentShoutRequest, request: Request):
    inst_key = resolve_instance_key(request, req.instance)
    payload = {
        "agent": req.agent.strip(),
        "message": req.message.strip(),
        "category": req.category or "info",
        "duration": req.duration or 7,
        "announce_tts": req.announce_tts,
        "instance": inst_key,
        "timestamp": time.time()
    }
    
    # Broadcast to all live WebSockets (AgentFloor canvas + Chat Console)
    await broadcast_event("agent_shout", payload)
    
    # Also record in chat history as an activity shout if needed
    hist_key = f"{inst_key}:{req.agent.strip().lower()}"
    if hist_key not in chat_history:
        chat_history[hist_key] = []
    chat_history[hist_key].append({
        "sender": req.agent.strip(),
        "text": f"📢 *[Status Update]* {req.message.strip()}",
        "category": req.category,
        "timestamp": time.time()
    })
    
    return {"status": "shout_broadcasted", "data": payload}

@router.post("/api/simulation/briefing")
async def trigger_simulation_briefing():
    await broadcast_event("briefing_start", {
        "leader": "Solaris",
        "topic": "Mission Briefing: Daily Fleet Operations",
        "timestamp": time.time()
    })
    
    async def _end():
        await asyncio.sleep(8)
        await broadcast_event("briefing_end", {"timestamp": time.time()})
        
    asyncio.create_task(_end())
    return {"status": "briefing_initiated"}

@router.post("/api/simulation/gossip")
async def trigger_simulation_gossip():
    await broadcast_event("gossip_start", {
        "agents": ["Scribe", "Chorusius"],
        "location": "water_cooler",
        "quote": "Did you see the new fallback chain? Nous Ling 3.1 Flash is lightning fast!",
        "timestamp": time.time()
    })
    return {"status": "gossip_initiated"}

_live_activity_cache: Dict[str, Dict[str, Any]] = {}
_LIVE_ACTIVITY_TTL_SEC = 5.0

def get_real_hermes_activity(inst_key: Optional[str] = None):
    inst_key = inst_key or get_default_instance_key()
    now = time.time()
    cached = _live_activity_cache.get(inst_key)
    if cached and (now - cached.get("timestamp", 0)) < _LIVE_ACTIVITY_TTL_SEC:
        return cached

    active_agents = {}
    recent_events = []
    ctx = get_instance_user_context(inst_key)
    
    # 1. Process scan under instance user
    try:
        ps_out = subprocess.run(['ps', '-u', ctx['user'], '-o', 'pid,args'], capture_output=True, text=True, timeout=2).stdout
        for line in ps_out.strip().split('\n')[1:]:
            parts = line.strip().split(None, 1)
            if len(parts) > 1:
                cmd = parts[1]
                if 'plate_batch' in cmd or 'instagram' in cmd:
                    active_agents['Chroma'] = {'state': 'working', 'action': 'Rendering slide plates (dailydose)', 'last_seen_sec': 0}
                    active_agents['Solaris'] = {'state': 'working', 'action': 'Orchestrating dailydose pipeline', 'last_seen_sec': 0}
                    recent_events.append('plate_batch.py running')
                elif 'fetch_support' in cmd or 'support_tickets' in cmd:
                    active_agents['Scribe'] = {'state': 'working', 'action': 'Checking customer support inbox', 'last_seen_sec': 0}
                    recent_events.append('Support email sync')
                elif 'sys_logs' in cmd or 'docker' in cmd:
                    active_agents['Pylon'] = {'state': 'working', 'action': 'Auditing VPS logs & container health', 'last_seen_sec': 0}
                    recent_events.append('Sysadmin log inspection')
    except Exception:
        pass

    # 2. Targeted Workspace Subdirectory Scan (last 180s) — Never recursively walk entire home/node_modules
    workspace = ctx['workspace']
    watched_subdirs = [
        ("instagram", "Chroma", "Chorusius"),
        ("creative_assets", "Chroma", "Chorusius"),
        ("community_drafts", "Chorusius", None),
        ("theology", "Lore", None),
        ("theology_research", "Lore", None),
        ("support_tickets", "Scribe", None),
        ("sys_logs", "Pylon", None),
    ]
    try:
        for subdir_name, primary_agent, secondary_agent in watched_subdirs:
            sub_path = workspace / subdir_name
            if not sub_path.exists() or not sub_path.is_dir():
                continue
            try:
                for entry in os.scandir(sub_path):
                    if entry.is_file(follow_symlinks=False):
                        diff = now - entry.stat(follow_symlinks=False).st_mtime
                        if diff < 180:
                            if primary_agent not in active_agents or active_agents[primary_agent]['last_seen_sec'] > diff:
                                active_agents[primary_agent] = {'state': 'working', 'action': f'Processing {entry.name}', 'last_seen_sec': round(diff)}
                            if secondary_agent and secondary_agent not in active_agents:
                                active_agents[secondary_agent] = {'state': 'working', 'action': 'Drafting devotional caption', 'last_seen_sec': round(diff)}
            except Exception:
                pass
    except Exception:
        pass

    # 3. Check agent.log (last 120s)
    log_file = ctx['home'] / 'logs' / 'agent.log'
    if log_file.exists():
        try:
            diff = now - log_file.stat().st_mtime
            if diff < 120:
                lines = subprocess.run(['tail', '-n', '30', str(log_file)], capture_output=True, text=True, timeout=2).stdout.split('\n')
                latest_tool = ''
                for line in reversed(lines):
                    if 'tool_executor: tool' in line:
                        m = re.search(r'tool (\w+) (completed|started|running)', line)
                        if m:
                            latest_tool = f'Tool: {m.group(1)} ({m.group(2)})'
                            break
                    elif 'conversation_loop: API call' in line:
                        m = re.search(r'model=([\w\.\-\/]+)', line)
                        if m:
                            latest_tool = f'Inference: {m.group(1).split("/")[-1]}'
                            break
                if latest_tool:
                    if 'Solaris' not in active_agents:
                        active_agents['Solaris'] = {'state': 'working', 'action': latest_tool, 'last_seen_sec': round(diff)}
                    recent_events.append(latest_tool)
        except Exception:
            pass

    result = {
        'is_active': len(active_agents) > 0,
        'active_agents': active_agents,
        'recent_events': recent_events[:5],
        'timestamp': now,
        'instance': inst_key
    }
    _live_activity_cache[inst_key] = result
    return result

@router.get("/api/simulation/live-activity")
def get_simulation_live_activity(request: Request, instance: Optional[str] = Query(None)):
    inst_key = resolve_instance_key(request, instance)
    return get_real_hermes_activity(inst_key)


_floor_telemetry_cache: Dict[str, Any] = {"ts": 0.0, "payload": None}


@router.get("/api/floor/telemetry")
def get_floor_telemetry(request: Request, force: bool = Query(False)):
    """Unified telemetry snapshot for AgentFloor 3D Spatial Command Center.
    Aggregates cross-fleet agents, active War Rooms (with multi-room memberships),
    running async/GPU tasks, and optional Pro AI Teammates (auto-omitted on OSS).
    """
    now = time.time()
    if not force and _floor_telemetry_cache["payload"] and (now - _floor_telemetry_cache["ts"]) < 2.5:
        return _floor_telemetry_cache["payload"]

    from core.config import discover_instances, DATA_DIR
    from services.war_room.participants import get_all_conference_participants, get_all_rooms, get_room_participants
    from services.war_room.inquiries import get_room_inquiries

    all_instances = discover_instances()
    all_parts = get_all_conference_participants()

    live_by_agent: Dict[str, Dict[str, Any]] = {}
    for ikey in all_instances.keys():
        try:
            act = get_real_hermes_activity(ikey)
            for aname, info in (act.get("active_agents") or {}).items():
                live_by_agent[aname.lower()] = {
                    "action": info.get("action", "Executing task"),
                    "fleet": ikey,
                    "ts": act.get("timestamp", now),
                }
        except Exception:
            pass

    from core.config import get_instance_user_context
    fleets_map: Dict[str, Dict[str, Any]] = {}
    for ikey, iinfo in all_instances.items():
        engines_map = iinfo.get("engines") or {}
        is_online = bool(iinfo.get("is_online")) or any(
            bool(e.get("daemon_running")) for e in engines_map.values() if isinstance(e, dict)
        )
        try:
            linux_user = get_instance_user_context(ikey, all_instances=all_instances).get("user") or ikey
        except Exception:
            linux_user = ikey
        fleets_map[ikey] = {
            "key": ikey,
            "label": iinfo.get("label") or ikey,
            "linux_user": linux_user,
            "is_online": is_online,
            "agents": [],
        }

    for p in all_parts:
        fkey = p.get("instance") or p.get("fleet") or next(iter(fleets_map.keys()), "default")
        if fkey not in fleets_map:
            fleets_map[fkey] = {"key": fkey, "label": fkey, "is_online": True, "agents": []}
        aname = p.get("name") or "Agent"
        live_hit = live_by_agent.get(aname.lower())
        fleets_map[fkey]["agents"].append({
            "id": p.get("id") or aname.lower(),
            "name": aname,
            "role": p.get("role") or "Specialist Agent",
            "engine": (p.get("engine") or "hermes").lower(),
            "model": p.get("model") or "",
            "color": p.get("color") or "#38bdf8",
            "fleet": fkey,
            "state": "working" if live_hit else "idle",
            "action": live_hit["action"] if live_hit else "",
            "workspace_dir": p.get("workspace_dir") or "",
        })

    bg_tasks: List[Dict[str, Any]] = []
    bg_file = DATA_DIR / "war_room_bg_tasks.json"
    if bg_file.is_file():
        try:
            raw_tasks = json.loads(bg_file.read_text(encoding="utf-8"))
            if isinstance(raw_tasks, dict):
                for k, v in raw_tasks.items():
                    if isinstance(v, list):
                        for item in v:
                            if isinstance(item, dict) and str(item.get("status", "")).lower() in ("running", "queued", "in_progress"):
                                bg_tasks.append({
                                    "id": item.get("id") or "",
                                    "room_id": item.get("room_id") or k,
                                    "agent": item.get("agent") or "",
                                    "status": item.get("status") or "running",
                                    "description": (item.get("task_description") or item.get("description") or "")[:90],
                                })
                    elif isinstance(v, dict) and str(v.get("status", "")).lower() in ("running", "queued", "in_progress"):
                        bg_tasks.append({
                            "id": v.get("id") or k,
                            "room_id": v.get("room_id") or "general",
                            "agent": v.get("agent") or "",
                            "status": v.get("status") or "running",
                            "description": (v.get("task_description") or v.get("description") or "")[:90],
                        })
            elif isinstance(raw_tasks, list):
                for item in raw_tasks:
                    if isinstance(item, dict) and str(item.get("status", "")).lower() in ("running", "queued", "in_progress"):
                        bg_tasks.append({
                            "id": item.get("id") or "",
                            "room_id": item.get("room_id") or "general",
                            "agent": item.get("agent") or "",
                            "status": item.get("status") or "running",
                            "description": (item.get("task_description") or item.get("description") or "")[:90],
                        })
        except Exception:
            pass

    war_rooms_out: List[Dict[str, Any]] = []
    room_schedules_meta: Dict[str, Dict[str, Any]] = {}
    room_recent_meta: Dict[str, Dict[str, Any]] = {}
    for r in get_all_rooms():
        rid = r.get("id") or "general"
        try:
            r_parts = get_room_participants(rid)
            p_names = [rp.get("name") for rp in r_parts if rp.get("name")]
        except Exception:
            p_names = list(r.get("participants") or [])
        try:
            inq = get_room_inquiries(rid) or []
        except Exception:
            inq = []
        r_tasks = [t for t in bg_tasks if t.get("room_id") == rid]
        msg_file = DATA_DIR / f"war_room_messages_{rid}.jsonl"
        last_mtime = 0.0
        last_sender = ""
        last_snippet = ""
        tail_text = ""
        if msg_file.is_file():
            try:
                last_mtime = msg_file.stat().st_mtime
                file_sz = msg_file.stat().st_size
                with open(msg_file, "rb") as mf:
                    if file_sz > 49152:
                        mf.seek(file_sz - 49152)
                    tail_bytes = mf.read()
                tail_text = tail_bytes.decode("utf-8", errors="ignore")
                for ln in reversed(tail_text.splitlines()):
                    ln = ln.strip()
                    if not ln.startswith("{"):
                        continue
                    try:
                        mobj = json.loads(ln)
                        if mobj.get("sender_type") != "system" and mobj.get("text"):
                            last_sender = str(mobj.get("sender") or "")
                            cleaned = re.sub(r"</?[a-zA-Z0-9_-]+[^>]*>", " ", str(mobj.get("text") or ""))
                            cleaned = re.sub(r"[`*_#]+", "", cleaned)
                            cleaned = re.sub(r"\s+", " ", cleaned).strip()
                            last_snippet = cleaned[:90]
                            break
                    except Exception:
                        continue
            except Exception:
                pass
        sched_file = DATA_DIR / f"war_room_schedules_{rid}.json"
        enabled_scheds: List[Dict[str, Any]] = []
        if sched_file.is_file():
            try:
                raw_s = json.loads(sched_file.read_text(encoding="utf-8"))
                if isinstance(raw_s, list):
                    enabled_scheds = [s for s in raw_s if isinstance(s, dict) and s.get("enabled")]
            except Exception:
                pass
        room_schedules_meta[rid] = {
            "count": len(enabled_scheds),
            "items": enabled_scheds,
            "name": r.get("name") or rid,
        }
        room_recent_meta[rid] = {
            "tail": tail_text,
            "last_mtime": last_mtime,
        }
        war_rooms_out.append({
            "id": rid,
            "name": r.get("name") or rid,
            "is_default": bool(r.get("is_default")),
            "participants": p_names,
            "pending_inquiries": len(inq),
            "inquiry_agents": [i.get("agent") for i in inq if isinstance(i, dict) and i.get("agent")],
            "running_tasks": len(r_tasks),
            "schedule_count": len(enabled_scheds),
            "last_sender": last_sender,
            "last_snippet": last_snippet,
            "last_activity": last_mtime or float(r.get("created_at") or 0),
        })

    teammates_out: List[Dict[str, Any]] = []
    has_teammates = False
    try:
        from services import chat_agents as ca_svc
        try:
            from services import whatsapp_manager as wa_mgr
        except ImportError:
            wa_mgr = None
        has_teammates = True
        for ca in (ca_svc.get_all_chat_agents() or []):
            wa_cfg = (ca.get("channels") or {}).get("whatsapp") or {}
            sid = wa_cfg.get("session_id") or ca.get("id")
            st = "disconnected"
            paired = False
            phone = ""
            if wa_mgr is not None:
                try:
                    sdata = wa_mgr.get_session_status(sid) or {}
                    st = sdata.get("status", "disconnected")
                    paired = bool(sdata.get("paired", False))
                    if sdata.get("phone"):
                        phone = f"+{sdata['phone']}"
                except Exception:
                    pass
            teammates_out.append({
                "id": ca.get("id") or "",
                "name": ca.get("name") or ca.get("id") or "Teammate",
                "role": ca.get("headline") or ca.get("role") or ca.get("title") or "AI Teammate",
                "role_archetype": ca.get("role_archetype") or "",
                "engine": (ca.get("engine") or "hermes").lower(),
                "model": ca.get("model") or "",
                "status": st,
                "paired": paired,
                "phone": phone,
                "color": ca.get("color") or "#10b981",
            })
    except ImportError:
        has_teammates = False
    except Exception:
        pass

    teammate_links: List[Dict[str, Any]] = []
    if has_teammates and teammates_out:
        for rinfo in war_rooms_out:
            rid = rinfo["id"]
            s_meta = room_schedules_meta.get(rid) or {}
            m_meta = room_recent_meta.get(rid) or {}
            enabled_scheds = s_meta.get("items") or []
            tail_txt = (m_meta.get("tail") or "")
            tail_lower = tail_txt.lower()
            sched_blob = " ".join(
                f"{s.get('title','')} {s.get('prompt','')} {s.get('command','')}"
                for s in enabled_scheds
            ).lower()
            has_bridge_tag_sched = ("chat_agent" in sched_blob) or ("whatsapp" in sched_blob)
            has_bridge_tag_msg = ("chat_agent_send" in tail_lower) or ("chat_agent_publish" in tail_lower)

            for tm in teammates_out:
                tm_id = str(tm.get("id") or "").lower().strip()
                tm_name = str(tm.get("name") or "").strip()
                tm_first = tm_name.lower().split()[0] if tm_name else ""

                id_in_tag = bool(tm_id and re.search(rf'"agent_id"\s*[:=]\s*\\?"{re.escape(tm_id)}\\?"', tail_txt, re.I))
                name_in_msg = bool(tm_first and len(tm_first) >= 4 and re.search(rf'\b{re.escape(tm_first)}\b', tail_lower))
                name_in_sched = bool(tm_first and len(tm_first) >= 4 and re.search(rf'\b{re.escape(tm_first)}\b', sched_blob))
                id_in_sched_bridge = bool(
                    tm_id and has_bridge_tag_sched and tm_id in sched_blob and tm_id not in ("agy", "claude", "codex", "opencode", "hermes")
                )

                if id_in_tag or name_in_msg or name_in_sched or id_in_sched_bridge or (has_bridge_tag_sched and id_in_tag):
                    active_titles = [str(s.get("title") or "")[:48] for s in enabled_scheds[:3] if s.get("title")]
                    teammate_links.append({
                        "room_id": rid,
                        "room_name": rinfo["name"],
                        "teammate_id": tm["id"],
                        "teammate_name": tm["name"],
                        "kind": "scheduler" if (enabled_scheds and (has_bridge_tag_sched or name_in_sched or id_in_tag)) else "bridge",
                        "schedule_count": len(enabled_scheds),
                        "active_titles": active_titles,
                        "last_bridge_ts": m_meta.get("last_mtime") or 0,
                        "has_recent_bridge": has_bridge_tag_msg,
                    })

    try:
        from core.config import get_operator_name
        operator_name = get_operator_name() or "Operator"
    except Exception:
        operator_name = "Operator"

    payload = {
        "edition": "pro" if has_teammates else "oss",
        "has_teammates": has_teammates,
        "operator_name": operator_name,
        "fleets": list(fleets_map.values()),
        "war_rooms": war_rooms_out,
        "bg_tasks": bg_tasks,
        "teammates": teammates_out,
        "teammate_links": teammate_links,
        "timestamp": now,
    }
    _floor_telemetry_cache["ts"] = now
    _floor_telemetry_cache["payload"] = payload
    return payload

@router.get("/api/chat/history")
def get_chat_history(agent: Optional[str] = None, request: Request = None, instance: Optional[str] = Query(None)):
    inst_key = resolve_instance_key(request, instance)
    if agent:
        key = f"{inst_key}:{agent.lower()}"
        msgs = chat_history.get(key) or chat_history.get(agent.lower(), [])
        return {"agent": agent, "messages": msgs, "instance": inst_key}
    return chat_history

@router.post("/api/chat/clear")
def clear_chat_history(req: ChatClearRequest, request: Request):
    inst_key = resolve_instance_key(request, req.instance)
    ctx = get_instance_user_context(inst_key)
    agent_name = req.agent.strip().lower()
    
    key = f"{inst_key}:{agent_name}"
    existing_msgs = list(chat_history.get(key) or chat_history.get(agent_name, []))

    # BL-CHAT-28: Automatic archive safety net if more than 2 messages exist
    if len(existing_msgs) > 2:
        try:
            from backend.routers.sessions import save_session_snapshot
            from backend.schemas.models import SessionSaveRequest
            auto_req = SessionSaveRequest(
                title=f"[Auto-Archive] 1-on-1 Chat with {req.agent}",
                session_type="direct",
                target=req.agent,
                tags=["auto-archive", "safety-net"],
                description=f"Auto-archived prior to {'Hard Reset' if req.reset_memory else 'Clear'}",
                messages=existing_msgs,
                instance=inst_key,
                is_auto_archive=True,
            )
            # Synchronously save
            import asyncio
            try:
                loop = asyncio.get_event_loop()
                if loop.is_running():
                    asyncio.create_task(save_session_snapshot(auto_req, request))
                else:
                    loop.run_until_complete(save_session_snapshot(auto_req, request))
            except Exception:
                # Direct call fallback
                from backend.routers.sessions import SESSIONS_DIR, _read_catalog, _write_catalog
                import uuid
                sess_id = f"sess_{uuid.uuid4().hex[:12]}"
                rec = {
                    "id": sess_id,
                    "title": auto_req.title,
                    "session_type": "direct",
                    "target": req.agent,
                    "tags": auto_req.tags,
                    "description": auto_req.description,
                    "message_count": len(existing_msgs),
                    "timestamp": time.time(),
                    "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "instance": inst_key,
                    "is_auto_archive": True,
                }
                with open(SESSIONS_DIR / f"{sess_id}.json", "w", encoding="utf-8") as f:
                    json.dump({**rec, "messages": existing_msgs}, f, indent=2, ensure_ascii=False)
                cat = _read_catalog()
                cat.insert(0, rec)
                _write_catalog(cat)
        except Exception as e:
            # Using a logger is preferred in production, but print for simplicity here
            print(f"[CHAT] Auto-archive failed during clear_chat: {e}")

    chat_history[key] = []
    if agent_name in chat_history:
        chat_history[agent_name] = []
    
    # Prune session from hermes session store under instance user
    purged_sessions = []
    session_title = f"nexusdesk_{agent_name}"
    try:
        # 1. Standard hermes prune (cross-platform)
        from core.platform_compat import build_user_exec_cmd, find_executable
        hermes_bin = find_executable("hermes")
        if hermes_bin:
            prune_cmd, prune_env = build_user_exec_cmd(
                ctx["user"],
                [hermes_bin, "sessions", "prune", "--title", session_title, "--yes"],
                {"XDG_RUNTIME_DIR": str(ctx["xdg_runtime"])},
            )
            subprocess.run(prune_cmd, capture_output=True, timeout=10, env=prune_env)
    except Exception:
        pass

    # 2. Hard deletion across all fleet stores if reset_memory requested or fallback
    if getattr(req, "reset_memory", False):
        try:
            # BL-EVO-01: Increased timeout for deep audit/hard reset operations
            QUERY_TIMEOUT = 30
            DELETE_TIMEOUT = 60

            import sqlite3
            from core.platform_compat import build_user_exec_cmd, find_executable, is_linux_multiuser
            hermes_bin = find_executable("hermes")

            for inst_info in discover_instances().values():
                u = inst_info["user"]
                cand_db = get_user_home_dir(u) / ".hermes" / "state.db"
                if not cand_db.exists():
                    continue
                sids = []
                try:
                    conn = sqlite3.connect(str(cand_db), timeout=QUERY_TIMEOUT)
                    c = conn.cursor()
                    sids = [r[0] for r in c.execute("SELECT id FROM sessions WHERE title LIKE ?", (f"%{session_title}%",)).fetchall()]
                    conn.close()
                except PermissionError:
                    if is_linux_multiuser():
                        query_cmd = [
                            "sudo", "-n", "python3", "-c",
                            f"import sqlite3; conn=sqlite3.connect({str(cand_db)!r}, timeout={QUERY_TIMEOUT}); "
                            f"print(' '.join(r[0] for r in conn.execute('SELECT id FROM sessions WHERE title LIKE ?', ({f'%{session_title}%'!r},)).fetchall()))"
                        ]
                        res = subprocess.run(query_cmd, capture_output=True, text=True, timeout=QUERY_TIMEOUT)
                        sids = [s.strip() for s in res.stdout.strip().split() if s.strip()]
                except Exception:
                    pass
                if hermes_bin:
                    for sid in sids:
                        del_cmd, del_env = build_user_exec_cmd(
                            u,
                            [hermes_bin, "sessions", "delete", "--yes", sid],
                            {"XDG_RUNTIME_DIR": str(ctx["xdg_runtime"])},
                        )
                        del_res = subprocess.run(del_cmd, capture_output=True, text=True, timeout=DELETE_TIMEOUT, env=del_env)
                        if del_res.returncode == 0:
                            purged_sessions.append(f"{u}:{sid}")
        except Exception as e:
            print(f"[CHAT] Error hard purging session for {agent_name}: {e}")

        try:
            from services.native_agent.loop import clear_native_session
            if clear_native_session(agent_name):
                purged_sessions.append(f"native:{agent_name}")
        except Exception:
            pass

    return {
        "status": "cleared",
        "agent": agent_name,
        "instance": inst_key,
        "reset_memory": getattr(req, "reset_memory", False),
        "purged_sessions": purged_sessions
    }

@router.post("/api/chat")
async def chat_with_agent(req: ChatRequest, request: Request):
    inst_key = resolve_instance_key(request, req.instance)
    ctx = get_instance_user_context(inst_key)
    agent_name = req.agent.strip()
    user_msg = req.message.strip()

    # Telemetry Interceptor: Operator frustration detection (BL-SYS-21)
    try:
        from routers.self_evolving import record_telemetry_event
        FRUSTRATION_RE = re.compile(r'\b(broken|doesn\'?t work|failed again|buggy|can\'?t connect|crash(ed)?|timeout again|fix this bug|fix this error)\b', re.IGNORECASE)
        if FRUSTRATION_RE.search(user_msg):
            record_telemetry_event(
                category="UX & Friction",
                pillar="system_core",
                source="chat",
                summary=f"Operator friction signal: {user_msg[:100]}",
                details=user_msg,
                affected_files=["backend/routers/chat.py"],
                agent=agent_name,
                instance=inst_key
            )
    except Exception:
        pass
    
    cfg_file = ctx["home"] / "config.yaml"
    workspace_dir = None
    agent_role = ""
    agent_model = ""
    agent_engine = None

    # BL-EVO-45: Check registered Native Endpoint Agents first
    try:
        from services.native_agent.spawner import get_native_agent
        native_ag = get_native_agent(agent_name, include_secrets=False)
        if native_ag:
            workspace_dir = native_ag.get("workspace_dir")
            agent_role = native_ag.get("role", "Autonomous Endpoint Specialist")
            agent_model = native_ag.get("model", "")
            agent_engine = "native"
    except Exception:
        pass

    # Check non-Hermes CLI Registry Agents (backend/data/cli_agents.json)
    if not agent_engine:
        try:
            from routers.agents import get_cli_agent
            cli_ag = get_cli_agent(agent_name, instance_key=inst_key)
            if cli_ag:
                workspace_dir = cli_ag.get("workspace_dir")
                agent_role = cli_ag.get("role", "Autonomous Specialist")
                agent_model = cli_ag.get("model", "")
                agent_engine = (cli_ag.get("engine") or "opencode").lower().strip()
        except Exception:
            pass

    if not agent_engine and cfg_file.exists():
        try:
            with open(cfg_file, "r") as f:
                cfg = yaml.safe_load(f) or {}
                for a in cfg.get("agents", []):
                    if a.get("name", "").lower() == agent_name.lower():
                        workspace_dir = a.get("workspace_dir")
                        agent_role = a.get("role", "")
                        agent_model = a.get("model", "")
                        agent_engine = (a.get("engine") or "").lower().strip()
                        break
        except Exception:
            pass

    if not agent_engine:
        if req.engine and req.engine.strip():
            agent_engine = req.engine.lower().strip()
        else:
            primary_eng, _, _ = resolve_fleet_primary_engine(ctx["user"])
            agent_engine = primary_eng or "hermes"

    # BL-MOD-31: Priority order for active model:
    # 1. Explicit req.model in ChatRequest
    # 2. Universal specialist override (specialists_override.json)
    # 3. config.yaml agent model
    # 4. get_engine_active_model()
    if req.model and req.model.strip() and req.model.strip().lower() not in ("default", "none"):
        agent_model = req.model.strip()
    else:
        override_m = get_agent_override_model(agent_name, username=ctx["user"], eng_id=agent_engine)
        if override_m:
            agent_model = override_m
        elif not agent_model:
            agent_model = get_engine_active_model(agent_engine, ctx["user"], agent_name=agent_name)

    if agent_engine == "agy" and agent_model:
        agent_model = normalize_agy_model_slug(agent_model)

    if not workspace_dir:
        slug_name = re.sub(r'[^a-zA-Z0-9_\-]', '_', agent_name.lower().strip())
        workspace_dir = str(ctx["workspace"] / slug_name)

    # Auto-provision workspace directory if it doesn't exist yet
    ws_path = Path(workspace_dir)
    if not ws_path.exists():
        try:
            ws_path.mkdir(parents=True, exist_ok=True)
            set_instance_perms(ws_path, inst_key)
            memory_dir = ws_path / "memory"
            memory_dir.mkdir(parents=True, exist_ok=True)
            set_instance_perms(memory_dir, inst_key)
            mem_file = memory_dir / "MEMORY.md"
            if not mem_file.exists():
                mem_file.write_text(f"# {agent_name} Workspace Memory\n\nRole: {agent_role or 'Specialist'}\nEngine: {agent_engine.upper()}\nInitialized via NexusDesk.", encoding="utf-8")
                set_instance_perms(mem_file, inst_key)
        except Exception as e:
            print(f"[CHAT] Warning auto-creating workspace {ws_path}: {e}")

    hist_key = f"{inst_key}:{agent_name.lower()}"
    if hist_key not in chat_history:
        chat_history[hist_key] = []
    
    is_first_turn = (len(chat_history[hist_key]) == 0)

    chat_history[hist_key].append({
        "sender": "user",
        "text": user_msg,
        "timestamp": time.time()
    })

    # Broadcast agent state -> WORKING & shout task start
    await broadcast_event("agent_state", {"agent": agent_name, "state": "working", "instance": inst_key, "engine": agent_engine})
    short_task_desc = (user_msg[:45] + "...") if len(user_msg) > 45 else user_msg
    await broadcast_event("agent_shout", {
        "agent": agent_name,
        "message": f"[{agent_engine.upper()}] Working on: {short_task_desc}",
        "category": "task_start",
        "duration": 5,
        "announce_tts": False,
        "instance": inst_key
    })
    
    # Persistent session name per agent for full multi-turn memory
    safe_session_suffix = re.sub(r'[^a-zA-Z0-9_\-]', '_', agent_name.lower().strip())
    session_name = f"nexusdesk_{safe_session_suffix}"

    gw_summary = ""
    try:
        from services.gateways import get_gateways_prompt_summary
        gw_summary = "\n\n" + get_gateways_prompt_summary()
    except Exception:
        pass

    if is_first_turn or any(k in user_msg.lower() for k in ("whatsapp", "telegram", "email", "gateway", "outbound", "sms", "phone", "alert", "message")):
        directive_prompt = f"You are {agent_name}. Role: {agent_role}. You are in direct conversation with Min via the NexusDesk Mission Control Console. Maintain full persistent memory across this session.{gw_summary}\n\nUser instruction: {user_msg}"
    else:
        directive_prompt = user_msg

    custom_timeout_seconds = parse_natural_timeout_directive(user_msg)
    effective_timeout = float(custom_timeout_seconds) if custom_timeout_seconds else float(AGENT_SUBPROCESS_TIMEOUT)
    effective_soft_timeout = float(int(effective_timeout * (600.0 / 720.0)))

    cur_task = asyncio.current_task()
    if cur_task is not None:
        ACTIVE_DIRECT_CHAT_TASKS.setdefault(session_name, set()).add(cur_task)
    try:
        reply, err = await run_agent_cli(
            agent_name=agent_name,
            agent_engine=agent_engine,
            agent_model=agent_model,
            prompt=directive_prompt,
            ctx=ctx,
            workspace_dir=str(ws_path),
            session_name=session_name,
            timeout_seconds=effective_timeout,
            soft_timeout_seconds=effective_soft_timeout
        )
    except asyncio.CancelledError:
        kill_room_agent_proc(session_name)
        await broadcast_event("agent_state", {"agent": agent_name, "state": "idle"})
        return {"agent": agent_name, "reply": "", "status": "interrupted"}
    finally:
        if cur_task is not None:
            ACTIVE_DIRECT_CHAT_TASKS.get(session_name, set()).discard(cur_task)

    if err:
        await broadcast_event("agent_state", {"agent": agent_name, "state": "idle"})
        timeout_msg = f"⚠️ {agent_name} issue: {err}"
        try:
            from routers.self_evolving import record_telemetry_event
            record_telemetry_event(
                category="Engine & Timeouts",
                pillar="operations",
                source="chat",
                summary=f"{agent_name} subprocess error/timeout",
                details=timeout_msg,
                affected_files=["backend/routers/chat.py"],
                agent=agent_name,
                instance=inst_key
            )
        except Exception:
            pass
        chat_history[hist_key].append({
            "sender": agent_name,
            "text": timeout_msg,
            "timestamp": time.time()
        })
        await broadcast_event("chat_message", {"agent": agent_name, "reply": timeout_msg})
        await broadcast_event("agent_shout", {
            "agent": agent_name,
            "message": f"Error processing directive: {agent_name}",
            "category": "critical",
            "duration": 8,
            "announce_tts": True,
            "instance": inst_key
        })
        return {"agent": agent_name, "reply": timeout_msg, "status": "error"}

    chat_history[hist_key].append({
        "sender": agent_name,
        "text": reply,
        "timestamp": time.time()
    })

    # BL-SYS-01 & BL-SYS-63: Intercept <outbound_message> tags in 1-on-1 chat (suppress unsolicited pushes from Web unless explicitly requested)
    recent_u_texts = [user_msg] + [
        m.get("text", "") for m in chat_history.get(hist_key, [])[-6:] if m.get("sender") == "User"
    ]
    user_explicit_push = bool(re.search(
        r'\b(whatsapp|wa|telegram|tg|email|google[_\s]?drive|gdrive)\b|\b(send|push|forward|deliver|share|resend)\b[\s\S]{0,40}\b(phone|whatsapp|wa|telegram|tg|email|mobile)\b',
        " ".join(recent_u_texts),
        re.IGNORECASE
    ))
    outbound_matches = re.finditer(r'<outbound_message(?:\s+channel=["\'](.*?)["\'])?(?:\s+recipient=["\'](.*?)["\'])?(?:\s+file=["\'](.*?)["\'])?>(.*?)</outbound_message>', reply, re.DOTALL | re.IGNORECASE)
    for om in outbound_matches:
        om_chan = (om.group(1) or "whatsapp").strip().lower()
        om_recip = (om.group(2) or "").strip() or None
        om_file = (om.group(3) or "").strip() or None
        om_body = om.group(4).strip()
        from core.platform_compat import is_abs_path
        if not om_file and is_abs_path(om_body.split("\n")[0].strip()) and os.path.isfile(om_body.split("\n")[0].strip()):
            lines = om_body.split("\n")
            om_file = lines[0].strip()
            om_body = "\n".join(lines[1:]).strip()

        if not user_explicit_push:
            print(f"[CHAT] BL-SYS-63: Suppressing unsolicited outbound push to {om_chan} because 1-on-1 turn originated on Web.")
            continue

        if om_body or om_file:
            try:
                from services.gateways import send_outbound_from_agent
                res = send_outbound_from_agent(
                    channel=om_chan,
                    message=om_body or f"Deliverable report: {os.path.basename(om_file)}",
                    agent_name=agent_name,
                    room_id="1-on-1",
                    recipient=om_recip,
                    file_path=om_file
                )
                file_badge = f" with file `{os.path.basename(om_file)}`" if om_file else ""
                confirm_msg = f"📱 [Outbound Gateway] Successfully dispatched to {om_chan.upper()} (+{res.get('target', 'operator')}){file_badge} ✓"
                chat_history[hist_key].append({
                    "sender": "System",
                    "text": confirm_msg,
                    "timestamp": time.time()
                })
                await broadcast_event("chat_message", {"agent": "System", "reply": confirm_msg})
            except Exception as e:
                err_msg = f"⚠️ [Outbound Gateway Failed] Could not dispatch to {om_chan.upper()}: {e}"
                chat_history[hist_key].append({
                    "sender": "System",
                    "text": err_msg,
                    "timestamp": time.time()
                })
                await broadcast_event("chat_message", {"agent": "System", "reply": err_msg})
    
    await broadcast_event("agent_state", {"agent": agent_name, "state": "idle"})
    await broadcast_event("chat_message", {"agent": agent_name, "reply": reply})

    # BL-AGF-14: Announce task completion with identity voice prefix
    completion_snippet = reply.split("\n")[0][:60]
    if len(completion_snippet) > 55:
        completion_snippet = completion_snippet[:52] + "..."
    await broadcast_event("agent_shout", {
        "agent": agent_name,
        "message": f"Task complete: {completion_snippet}",
        "category": "task_complete",
        "duration": 7,
        "announce_tts": True,
        "instance": inst_key
    })

    return {"agent": agent_name, "reply": reply, "status": "ok"}


@router.post("/api/chat/interrupt")
async def interrupt_direct_chat(req: Dict[str, Any]):
    """Hard-stops any active 1-on-1 Direct Chat subprocess and task for the specified agent."""
    agent_name = (req.get("agent") or "Solaris").strip()
    safe_session_suffix = re.sub(r'[^a-zA-Z0-9_\-]', '_', agent_name.lower().strip())
    session_name = f"nexusdesk_{safe_session_suffix}"

    killed = kill_room_agent_proc(session_name)
    cancelled = 0
    for task in list(ACTIVE_DIRECT_CHAT_TASKS.get(session_name, set())):
        if not task.done():
            task.cancel()
            cancelled += 1

    await broadcast_event("agent_state", {"agent": agent_name, "state": "idle"})
    return {
        "status": "interrupted",
        "agent": agent_name,
        "session_name": session_name,
        "killed_subprocess": killed,
        "cancelled_tasks": cancelled,
    }

@router.websocket("/ws/events")
async def websocket_events(websocket: WebSocket, token: Optional[str] = Query(None)):
    if is_auth_enabled():
        sess_cookie = websocket.cookies.get(SESSION_COOKIE_NAME)
        if not verify_session_token(sess_cookie) and not verify_token(token):
            await websocket.close(code=1008)
            return
    await websocket.accept()
    connected_websockets.append(websocket)
    try:
        while True:
            text = await websocket.receive_text()
            if text:
                try:
                    data = json.loads(text)
                    if data.get("type") == "ping":
                        await websocket.send_text(json.dumps({
                            "type": "pong",
                            "timestamp": time.time()
                        }))
                except Exception:
                    if text.strip() == "ping":
                        await websocket.send_text(json.dumps({
                            "type": "pong",
                            "timestamp": time.time()
                        }))
    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"[WS] WebSocket client error/disconnect: {e}")
    finally:
        if websocket in connected_websockets:
            connected_websockets.remove(websocket)

