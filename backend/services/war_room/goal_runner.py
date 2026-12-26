"""
NexusDesk War Room Autonomous Goal Runner & Plan Approval Gate (BL-WAR-62 Phase 3)
==================================================================================
Provides:
  1. Per-room persistent Mission State (`goal` + `plan`) stored in
     `backend/data/war_room_goals_{safe_rid}.json` (strictly additive & isolated).
  2. `/plan` Review Gate: drafts a structured 3-6 milestone plan BEFORE any
     shell/write tools execute; operator can edit steps inline and approve.
  3. `/goal` Autonomous Mission Loop: runs bounded sequential War Room turns
     until milestones + optional shell `verify_cmd` pass, enforcing:
       - Hard turn budget cap (`default max_turns = 10`, max `25`)
       - 2-strike consecutive-failure auto-pause + Operator Inquiry escalation
       - Instant live Pause / Resume / Stop via WebSocket (`war_room_goal_updated`)
"""

import asyncio
import json
import re
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from core.config import DATA_DIR, broadcast_event
from services.war_room.execution import append_war_room_message, read_war_room_history
from services.war_room.inquiries import get_room_inquiries, set_room_inquiry
from services.war_room.participants import get_all_rooms
from services.war_room.tasks import get_room_sandbox_path

ACTIVE_GOAL_TASKS: Dict[str, asyncio.Task] = {}
DEFAULT_GOAL_MAX_TURNS = 10
HARD_MAX_GOAL_TURNS = 25
DEFAULT_MAX_CONSECUTIVE_FAILURES = 2


def _safe_room_id(room_id: str = "general") -> str:
    return re.sub(r"[^a-zA-Z0-9_\-]", "_", (room_id or "general").strip()) or "general"


def get_room_mission_file(room_id: str = "general") -> Path:
    return DATA_DIR / f"war_room_goals_{_safe_room_id(room_id)}.json"


def _default_goal_state(room_id: str) -> Dict[str, Any]:
    return {
        "room_id": (room_id or "general").strip(),
        "status": "idle",  # idle | running | paused | completed | stopped | failed
        "objective": "",
        "milestones": [],
        "verify_cmd": "",
        "max_turns": DEFAULT_GOAL_MAX_TURNS,
        "turns_used": 0,
        "consecutive_failures": 0,
        "max_consecutive_failures": DEFAULT_MAX_CONSECUTIVE_FAILURES,
        "last_verify_ok": None,
        "last_verify_output": "",
        "pause_reason": "",
        "started_at": 0.0,
        "updated_at": 0.0,
    }


def _default_plan_state() -> Dict[str, Any]:
    return {
        "status": "none",  # none | drafting | awaiting_approval | approved | rejected
        "title": "",
        "objective": "",
        "steps": [],
        "verify_cmd": "",
        "max_turns": DEFAULT_GOAL_MAX_TURNS,
        "draft_mode": "deterministic",
        "created_at": 0.0,
        "updated_at": 0.0,
    }


def load_room_mission_state(room_id: str = "general") -> Dict[str, Any]:
    """Loads persisted goal + plan state for a War Room (safe defaults for legacy rooms)."""
    rid = (room_id or "general").strip()
    mf = get_room_mission_file(rid)
    state = {
        "room_id": rid,
        "goal": _default_goal_state(rid),
        "plan": _default_plan_state(),
    }
    if mf.exists():
        try:
            raw = json.loads(mf.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("goal"), dict):
                    state["goal"].update(raw["goal"])
                if isinstance(raw.get("plan"), dict):
                    state["plan"].update(raw["plan"])
        except Exception as e:
            print(f"[WAR_ROOM_GOAL] Warning loading mission state for {rid}: {e}")

    # Reconcile stale "running" status across daemon restarts
    safe_rid = _safe_room_id(rid)
    running_task = ACTIVE_GOAL_TASKS.get(safe_rid)
    if state["goal"].get("status") == "running" and (not running_task or running_task.done()):
        state["goal"]["status"] = "paused"
        if not state["goal"].get("pause_reason"):
            state["goal"]["pause_reason"] = "Paused after server restart — click Resume to continue."
    return state


def save_room_mission_state(room_id: str, state: Dict[str, Any]) -> Dict[str, Any]:
    rid = (room_id or "general").strip()
    now = time.time()
    state["room_id"] = rid
    if isinstance(state.get("goal"), dict):
        state["goal"]["room_id"] = rid
        state["goal"]["updated_at"] = now
    if isinstance(state.get("plan"), dict):
        state["plan"]["updated_at"] = now
    mf = get_room_mission_file(rid)
    try:
        mf.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception as e:
        print(f"[WAR_ROOM_GOAL] Warning saving mission state for {rid}: {e}")
    return state


def _normalize_milestones(raw_items: Optional[List[Any]], default_owner: str = "Solaris") -> List[Dict[str, Any]]:
    cleaned: List[Dict[str, Any]] = []
    if not isinstance(raw_items, list):
        return cleaned
    for idx, item in enumerate(raw_items[:12], start=1):
        if isinstance(item, str):
            title = item.strip()[:160]
            if not title:
                continue
            cleaned.append({
                "id": f"m{idx}",
                "title": title,
                "owner": default_owner,
                "status": "pending",
            })
        elif isinstance(item, dict):
            title = str(item.get("title") or item.get("text") or "").strip()[:160]
            if not title:
                continue
            st = str(item.get("status") or "pending").strip().lower()
            if st not in ("pending", "in_progress", "done", "failed"):
                st = "pending"
            cleaned.append({
                "id": str(item.get("id") or f"m{idx}").strip()[:24],
                "title": title,
                "owner": str(item.get("owner") or default_owner).strip().lstrip("@")[:32] or default_owner,
                "status": st,
            })
    return cleaned


def _get_room_participant_names(room_id: str) -> List[str]:
    try:
        rooms = get_all_rooms()
        matched = next((r for r in rooms if r.get("id") == room_id), None)
        if matched and isinstance(matched.get("participants"), list) and matched["participants"]:
            return [str(p).strip() for p in matched["participants"] if str(p).strip()]
    except Exception:
        pass
    return ["Solaris", "Claude", "Agy"]


def _draft_plan_llm_sync(objective: str, participants: List[str]) -> Optional[List[Dict[str, Any]]]:
    """Uses the fast dispatcher LLM to draft 3-6 crisp milestones before execution."""
    try:
        from services.war_room.orchestration import (
            get_llm_provider_creds,
            load_dispatcher_config,
            resolve_agent_model_creds,
        )

        cfg = load_dispatcher_config()
        creds = None
        model = cfg.get("llm_model", "gemini-2.5-flash")

        if cfg.get("llm_source") == "agent":
            agent_creds = resolve_agent_model_creds(
                cfg.get("llm_agent_name", "Chroma"),
                model_override=cfg.get("llm_model"),
            )
            if agent_creds:
                creds = {"api_key": agent_creds["api_key"], "base_url": agent_creds["base_url"]}
                model = agent_creds["model"]

        if not creds:
            creds = get_llm_provider_creds(cfg.get("llm_provider", "abacus"))

        if not creds or not creds.get("api_key") or not creds.get("base_url"):
            return None

        agents_csv = ", ".join(participants) if participants else "Solaris, Claude, Agy"
        system_prompt = (
            "You are a concise Technical Mission Planner for a Multi-Agent War Room.\n"
            "Given an objective and available agents, output ONLY a JSON array of 4 to 6 concrete milestones.\n"
            "Each item must be: {\"id\": \"m1\", \"title\": \"Short concrete deliverable or step\", \"owner\": \"AgentName\"}.\n"
            "Use only agent names from the provided list. Keep each title under 85 characters. No markdown prose outside the JSON array."
        )
        user_prompt = f"Objective: {objective}\nAvailable Agents: {agents_csv}\nOutput JSON array:"

        url = creds["base_url"].rstrip("/") + "/chat/completions"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.15,
            "max_tokens": 500,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {creds['api_key']}",
                "User-Agent": "NexusDesk-GoalPlanner/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            resp_data = json.loads(resp.read().decode("utf-8"))
            content = resp_data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
            m = re.search(r"\[[\s\S]*\]", content)
            if m:
                arr = json.loads(m.group(0))
                if isinstance(arr, list) and arr:
                    return _normalize_milestones(arr, default_owner=participants[0] if participants else "Solaris")
    except Exception as e:
        print(f"[WAR_ROOM_GOAL] Plan LLM fallback: {e}")
    return None


def _build_deterministic_milestones(objective: str, participants: List[str]) -> List[Dict[str, Any]]:
    p0 = participants[0] if len(participants) > 0 else "Solaris"
    p1 = participants[1] if len(participants) > 1 else p0
    p2 = participants[2] if len(participants) > 2 else p1
    short_obj = objective.strip()[:72]
    return [
        {"id": "m1", "title": f"Inspect context, inputs & constraints for: {short_obj}", "owner": p0, "status": "pending"},
        {"id": "m2", "title": "Implement core solution / analysis and write deliverables", "owner": p1, "status": "pending"},
        {"id": "m3", "title": "Verify outputs, edge cases, and acceptance criteria", "owner": p2, "status": "pending"},
        {"id": "m4", "title": "Synthesize executive summary and final deliverable paths", "owner": p0, "status": "pending"},
    ]


async def broadcast_mission_update(room_id: str, state: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    st = state if state is not None else load_room_mission_state(room_id)
    await broadcast_event("war_room_goal_updated", {
        "room_id": (room_id or "general").strip(),
        "goal": st["goal"],
        "plan": st["plan"],
    })
    return st


async def draft_room_plan(
    room_id: str,
    objective: str,
    verify_cmd: str = "",
    max_turns: int = DEFAULT_GOAL_MAX_TURNS,
) -> Dict[str, Any]:
    """Drafts a reviewable step-by-step milestone plan BEFORE any tool execution."""
    rid = (room_id or "general").strip()
    clean_obj = (objective or "").strip()
    if not clean_obj:
        raise ValueError("Plan objective cannot be empty")
    capped_turns = max(1, min(int(max_turns or DEFAULT_GOAL_MAX_TURNS), HARD_MAX_GOAL_TURNS))
    participants = _get_room_participant_names(rid)

    steps = await asyncio.to_thread(_draft_plan_llm_sync, clean_obj, participants)
    draft_mode = "llm"
    if not steps:
        steps = _build_deterministic_milestones(clean_obj, participants)
        draft_mode = "deterministic"

    state = load_room_mission_state(rid)
    state["plan"] = {
        "status": "awaiting_approval",
        "title": clean_obj[:96],
        "objective": clean_obj,
        "steps": steps,
        "verify_cmd": (verify_cmd or "").strip()[:300],
        "max_turns": capped_turns,
        "draft_mode": draft_mode,
        "created_at": time.time(),
        "updated_at": time.time(),
    }
    save_room_mission_state(rid, state)

    plan_lines = [
        f"📋 **Plan Drafted (Awaiting Approval)** — *{clean_obj}*",
        "",
    ]
    for idx, st_item in enumerate(steps, start=1):
        plan_lines.append(f"{idx}. **{st_item['title']}** *(@{st_item['owner']})*")
    if state["plan"]["verify_cmd"]:
        plan_lines.append(f"\n**Verify Gate:** `{state['plan']['verify_cmd']}`")
    plan_lines.append("\n*No files or commands have been executed yet. Review or edit steps in the Mission panel and click **Approve & Execute**.*")

    plan_msg = {
        "id": str(uuid.uuid4()),
        "room_id": rid,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": "\n".join(plan_lines),
        "timestamp": time.time(),
        "mission_meta": {"event": "plan_drafted", "step_count": len(steps)},
    }
    append_war_room_message(plan_msg, room_id=rid)
    await broadcast_event("war_room_message", plan_msg)
    await broadcast_mission_update(rid, state)
    return state


async def _run_verify_gate(room_id: str, verify_cmd: str) -> Tuple[bool, str]:
    """Runs optional verification command inside the room's sandbox with a 60s hard timeout."""
    cmd = (verify_cmd or "").strip()
    if not cmd:
        return True, ""
    sandbox_dir = str(get_room_sandbox_path(room_id))
    try:
        proc = await asyncio.create_subprocess_shell(
            cmd,
            cwd=sandbox_dir,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            stdout_b, _ = await asyncio.wait_for(proc.communicate(), timeout=60.0)
        except asyncio.TimeoutError:
            try:
                proc.kill()
            except Exception:
                pass
            return False, "Verify gate timed out after 60s."
        out_txt = (stdout_b or b"").decode("utf-8", errors="replace").strip()
        if len(out_txt) > 900:
            out_txt = out_txt[-900:]
        return proc.returncode == 0, out_txt or f"(exit code {proc.returncode})"
    except Exception as e:
        return False, f"Verify command execution error: {e}"


def _parse_goal_markers(reply_text: str, milestones: List[Dict[str, Any]]) -> Tuple[List[str], bool]:
    """Extracts `<milestone_done id="mX"/>` and `<goal_complete/>` markers from an agent reply."""
    if not reply_text:
        return [], False
    done_ids = [
        m.strip().lower()
        for m in re.findall(r'<milestone_done\s+id=["\']?([a-zA-Z0-9_\-]+)["\']?\s*/?>', reply_text, re.IGNORECASE)
    ]
    done_ids.extend(
        m.strip().lower()
        for m in re.findall(r'\[MILESTONE_DONE\s*:\s*([a-zA-Z0-9_\-]+)\]', reply_text, re.IGNORECASE)
    )
    goal_done = bool(
        re.search(r'<goal_complete\s*/?>|\[GOAL_COMPLETE\]', reply_text, re.IGNORECASE)
    )
    valid_ids = {str(ms.get("id") or "").lower() for ms in milestones}
    matched = [mid for mid in dict.fromkeys(done_ids) if mid in valid_ids]
    return matched, goal_done


async def _escalate_goal_pause_inquiry(room_id: str, reason: str) -> None:
    """Posts an Operator Inquiry card when the goal loop auto-pauses (e.g. 2-strike guard)."""
    inquiry_entry = {
        "id": str(uuid.uuid4()),
        "room_id": room_id,
        "agent": "Goal Runner",
        "engine": "system",
        "color": "#f59e0b",
        "timestamp": time.time(),
        "status": "input_needed",
        "question": f"Autonomous /goal paused: {reason}",
        "next_step": "Review recent output or verification error, then click Resume Goal or Stop Goal.",
        "chips": [
            {"label": "Adjust Approach & Retry", "prompt": "@Solaris Inspect the recent blocker and propose a corrected approach."},
            {"label": "Summarize Current State", "prompt": "@Solaris Summarize what milestones are done vs blocked."},
        ],
    }
    set_room_inquiry(room_id, inquiry_entry)
    await broadcast_event("war_room_inquiries_updated", {"room_id": room_id, "inquiries": get_room_inquiries(room_id)})


async def _goal_loop_worker(room_id: str) -> None:
    """Bounded autonomous War Room mission loop with turn budget & 2-strike auto-pause."""
    from routers.war_room.chat_turn import _war_room_chat_impl
    from routers.war_room.routing_helpers import is_room_busy
    from schemas.models import WarRoomChatRequest

    rid = (room_id or "general").strip()
    safe_rid = _safe_room_id(rid)

    try:
        while True:
            state = load_room_mission_state(rid)
            goal = state["goal"]
            if goal.get("status") != "running":
                break

            max_turns = max(1, min(int(goal.get("max_turns") or DEFAULT_GOAL_MAX_TURNS), HARD_MAX_GOAL_TURNS))
            turns_used = int(goal.get("turns_used") or 0)
            if turns_used >= max_turns:
                goal["status"] = "paused"
                goal["pause_reason"] = f"Turn budget reached ({turns_used}/{max_turns}). Click Resume or raise budget to continue."
                save_room_mission_state(rid, state)
                await _escalate_goal_pause_inquiry(rid, goal["pause_reason"])
                await broadcast_mission_update(rid, state)
                break

            # Wait briefly if a manual turn is currently in flight
            waited = 0
            while is_room_busy(rid) and waited < 60:
                await asyncio.sleep(2.0)
                waited += 2
                if load_room_mission_state(rid)["goal"].get("status") != "running":
                    return

            # Pick the active or next pending milestone
            milestones = goal.get("milestones") or []
            active_ms = next((m for m in milestones if m.get("status") == "in_progress"), None)
            if not active_ms:
                active_ms = next((m for m in milestones if m.get("status") in ("pending", "failed")), None)
                if active_ms:
                    active_ms["status"] = "in_progress"
                    save_room_mission_state(rid, state)
                    await broadcast_mission_update(rid, state)

            # Check if all milestones are already done
            if milestones and all(m.get("status") == "done" for m in milestones):
                verify_ok, verify_out = await _run_verify_gate(rid, goal.get("verify_cmd") or "")
                goal["last_verify_ok"] = verify_ok
                goal["last_verify_output"] = verify_out
                if verify_ok:
                    goal["status"] = "completed"
                    goal["pause_reason"] = ""
                    save_room_mission_state(rid, state)
                    done_msg = {
                        "id": str(uuid.uuid4()),
                        "room_id": rid,
                        "sender": "NexusDesk Moderator",
                        "sender_type": "system",
                        "text": f"🎯 **Autonomous `/goal` Completed** ({turns_used}/{max_turns} turns): *{goal['objective']}*" + (f"\n✅ Verify gate passed: `{goal['verify_cmd']}`" if goal.get("verify_cmd") else ""),
                        "timestamp": time.time(),
                        "mission_meta": {"event": "goal_completed"},
                    }
                    append_war_room_message(done_msg, room_id=rid)
                    await broadcast_event("war_room_message", done_msg)
                    await broadcast_mission_update(rid, state)
                    break

            target_owner = (active_ms.get("owner") if active_ms else None) or _get_room_participant_names(rid)[0]
            ms_lines = []
            for m in milestones:
                icon = "✅" if m["status"] == "done" else ("▶" if m["status"] == "in_progress" else "○")
                ms_lines.append(f"  {icon} [{m['id']}] {m['title']} (@{m['owner']})")
            checklist_txt = "\n".join(ms_lines) if ms_lines else "  (Single-goal objective)"
            verify_feedback = ""
            if goal.get("last_verify_ok") is False and goal.get("last_verify_output"):
                verify_feedback = f"\nPrevious verification gate FAILED (`{goal.get('verify_cmd')}`):\n```\n{goal['last_verify_output'][:400]}\n```\nFix this failure first."

            next_turn_num = turns_used + 1
            focus_line = f"Current milestone to execute: `[{active_ms['id']}] {active_ms['title']}`." if active_ms else "Advance the objective cleanly."
            directive = (
                f"@{target_owner} [AUTONOMOUS GOAL — Turn {next_turn_num}/{max_turns}]\n"
                f"Objective: {goal['objective']}\n"
                f"Checklist:\n{checklist_txt}\n"
                f"{focus_line}{verify_feedback}\n"
                f"When you verify a milestone is complete, include `<milestone_done id=\"{active_ms['id'] if active_ms else 'm1'}\"/>` in your reply. "
                f"When the entire objective is complete and verified, include `<goal_complete/>`. Keep your reply concise and avoid unnecessary handoffs."
            )

            pre_msgs = read_war_room_history(rid, limit=5)
            pre_last_id = pre_msgs[-1].get("id") if pre_msgs else None

            turn_failed = False
            fail_reason = ""
            try:
                req = WarRoomChatRequest(
                    room_id=rid,
                    message=directive,
                    target_agents=[target_owner],
                    handoff_enabled=False,
                    max_turns=1,
                    max_hops=1,
                    preflight_mode="instant",
                    async_dispatch=False,
                )
                await _war_room_chat_impl(req)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                turn_failed = True
                fail_reason = str(exc)

            # Re-read latest state (operator might have paused or stopped mid-turn)
            state = load_room_mission_state(rid)
            goal = state["goal"]
            goal["turns_used"] = int(goal.get("turns_used") or 0) + 1
            if goal.get("status") != "running":
                save_room_mission_state(rid, state)
                await broadcast_mission_update(rid, state)
                break

            post_msgs = read_war_room_history(rid, limit=12)
            new_agent_msgs = []
            seen_anchor = pre_last_id is None
            for pm in post_msgs:
                if not seen_anchor:
                    if pm.get("id") == pre_last_id:
                        seen_anchor = True
                    continue
                if pm.get("sender_type") == "agent":
                    new_agent_msgs.append(pm)

            latest_reply = new_agent_msgs[-1].get("text", "") if new_agent_msgs else ""
            if new_agent_msgs and new_agent_msgs[-1].get("is_error"):
                turn_failed = True
                fail_reason = latest_reply[:180] or "Agent turn returned an error."
            elif not new_agent_msgs and not turn_failed:
                turn_failed = True
                fail_reason = "Agent turn produced no reply."

            marked_ids, goal_complete_flag = _parse_goal_markers(latest_reply, goal.get("milestones") or [])
            for ms in (goal.get("milestones") or []):
                if str(ms.get("id") or "").lower() in marked_ids:
                    ms["status"] = "done"

            # Run optional verify gate when milestone completed or goal claimed complete
            verify_cmd = (goal.get("verify_cmd") or "").strip()
            should_verify = bool(verify_cmd and (marked_ids or goal_complete_flag))
            if should_verify and not turn_failed:
                v_ok, v_out = await _run_verify_gate(rid, verify_cmd)
                goal["last_verify_ok"] = v_ok
                goal["last_verify_output"] = v_out
                if not v_ok:
                    turn_failed = True
                    fail_reason = f"Verify gate `{verify_cmd}` failed: {v_out[:160]}"
                    if active_ms:
                        for ms in (goal.get("milestones") or []):
                            if ms.get("id") == active_ms.get("id"):
                                ms["status"] = "failed"
                    goal_complete_flag = False

            if turn_failed:
                goal["consecutive_failures"] = int(goal.get("consecutive_failures") or 0) + 1
                max_strikes = int(goal.get("max_consecutive_failures") or DEFAULT_MAX_CONSECUTIVE_FAILURES)
                if goal["consecutive_failures"] >= max_strikes:
                    goal["status"] = "paused"
                    goal["pause_reason"] = f"Auto-paused after {goal['consecutive_failures']} consecutive failures: {fail_reason}"
                    save_room_mission_state(rid, state)
                    pause_msg = {
                        "id": str(uuid.uuid4()),
                        "room_id": rid,
                        "sender": "NexusDesk Moderator",
                        "sender_type": "system",
                        "text": f"⏸️ **Goal Auto-Paused (2-Strike Safety Guard)**: {goal['pause_reason']}",
                        "timestamp": time.time(),
                        "mission_meta": {"event": "goal_auto_paused"},
                    }
                    append_war_room_message(pause_msg, room_id=rid)
                    await broadcast_event("war_room_message", pause_msg)
                    await _escalate_goal_pause_inquiry(rid, goal["pause_reason"])
                    await broadcast_mission_update(rid, state)
                    break
            else:
                goal["consecutive_failures"] = 0

            all_ms_done = bool(goal.get("milestones")) and all(m.get("status") == "done" for m in goal["milestones"])
            if (goal_complete_flag or all_ms_done) and not turn_failed:
                if verify_cmd and not should_verify:
                    v_ok, v_out = await _run_verify_gate(rid, verify_cmd)
                    goal["last_verify_ok"] = v_ok
                    goal["last_verify_output"] = v_out
                    if not v_ok:
                        goal["consecutive_failures"] = int(goal.get("consecutive_failures") or 0) + 1
                        save_room_mission_state(rid, state)
                        await broadcast_mission_update(rid, state)
                        await asyncio.sleep(1.5)
                        continue
                for ms in (goal.get("milestones") or []):
                    ms["status"] = "done"
                goal["status"] = "completed"
                goal["pause_reason"] = ""
                save_room_mission_state(rid, state)
                done_msg = {
                    "id": str(uuid.uuid4()),
                    "room_id": rid,
                    "sender": "NexusDesk Moderator",
                    "sender_type": "system",
                    "text": f"🎯 **Autonomous `/goal` Completed** ({goal['turns_used']}/{max_turns} turns): *{goal['objective']}*",
                    "timestamp": time.time(),
                    "mission_meta": {"event": "goal_completed"},
                }
                append_war_room_message(done_msg, room_id=rid)
                await broadcast_event("war_room_message", done_msg)
                await broadcast_mission_update(rid, state)
                break

            save_room_mission_state(rid, state)
            await broadcast_mission_update(rid, state)
            await asyncio.sleep(1.5)
    except asyncio.CancelledError:
        pass
    finally:
        if ACTIVE_GOAL_TASKS.get(safe_rid) is asyncio.current_task():
            ACTIVE_GOAL_TASKS.pop(safe_rid, None)


async def start_goal_loop(
    room_id: str,
    objective: str,
    milestones: Optional[List[Any]] = None,
    verify_cmd: str = "",
    max_turns: int = DEFAULT_GOAL_MAX_TURNS,
) -> Dict[str, Any]:
    """Starts a new bounded autonomous `/goal` mission loop in a War Room."""
    rid = (room_id or "general").strip()
    safe_rid = _safe_room_id(rid)
    clean_obj = (objective or "").strip()
    if not clean_obj:
        raise ValueError("Goal objective cannot be empty")

    # Cancel any previous runner task cleanly
    prev = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
    if prev and not prev.done():
        prev.cancel()

    participants = _get_room_participant_names(rid)
    norm_ms = _normalize_milestones(milestones, default_owner=participants[0] if participants else "Solaris")
    if not norm_ms:
        norm_ms = _build_deterministic_milestones(clean_obj, participants)

    capped_turns = max(1, min(int(max_turns or DEFAULT_GOAL_MAX_TURNS), HARD_MAX_GOAL_TURNS))
    state = load_room_mission_state(rid)
    state["goal"] = {
        "room_id": rid,
        "status": "running",
        "objective": clean_obj,
        "milestones": norm_ms,
        "verify_cmd": (verify_cmd or "").strip()[:300],
        "max_turns": capped_turns,
        "turns_used": 0,
        "consecutive_failures": 0,
        "max_consecutive_failures": DEFAULT_MAX_CONSECUTIVE_FAILURES,
        "last_verify_ok": None,
        "last_verify_output": "",
        "pause_reason": "",
        "started_at": time.time(),
        "updated_at": time.time(),
    }
    save_room_mission_state(rid, state)

    start_msg = {
        "id": str(uuid.uuid4()),
        "room_id": rid,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": (
            f"🎯 **Autonomous `/goal` Started** (budget: `{capped_turns}` turns · 2-strike auto-pause ON)\n"
            f"> {clean_obj}"
            + (f"\n- Verify Gate: `{state['goal']['verify_cmd']}`" if state["goal"]["verify_cmd"] else "")
        ),
        "timestamp": time.time(),
        "mission_meta": {"event": "goal_started"},
    }
    append_war_room_message(start_msg, room_id=rid)
    await broadcast_event("war_room_message", start_msg)
    await broadcast_mission_update(rid, state)

    task = asyncio.create_task(_goal_loop_worker(rid))
    ACTIVE_GOAL_TASKS[safe_rid] = task
    return state


async def control_goal_loop(
    room_id: str,
    action: str,
    milestone_id: Optional[str] = None,
    max_turns: Optional[int] = None,
) -> Dict[str, Any]:
    """Controls an active/paused goal: pause | resume | stop | reset | toggle_milestone."""
    rid = (room_id or "general").strip()
    safe_rid = _safe_room_id(rid)
    act = (action or "").strip().lower()
    state = load_room_mission_state(rid)
    goal = state["goal"]

    if act == "pause":
        goal["status"] = "paused"
        goal["pause_reason"] = "Paused by operator."
        t = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if t and not t.done():
            t.cancel()
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "resume":
        if not goal.get("objective"):
            raise ValueError("No goal configured to resume")
        if max_turns is not None:
            goal["max_turns"] = max(1, min(int(max_turns), HARD_MAX_GOAL_TURNS))
        elif int(goal.get("turns_used") or 0) >= int(goal.get("max_turns") or DEFAULT_GOAL_MAX_TURNS):
            goal["max_turns"] = min(int(goal.get("turns_used") or 0) + 5, HARD_MAX_GOAL_TURNS)
        goal["status"] = "running"
        goal["consecutive_failures"] = 0
        goal["pause_reason"] = ""
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
        prev = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if prev and not prev.done():
            prev.cancel()
        ACTIVE_GOAL_TASKS[safe_rid] = asyncio.create_task(_goal_loop_worker(rid))
    elif act == "stop":
        goal["status"] = "stopped"
        goal["pause_reason"] = "Stopped by operator."
        t = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if t and not t.done():
            t.cancel()
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "reset":
        t = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if t and not t.done():
            t.cancel()
        state["goal"] = _default_goal_state(rid)
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "toggle_milestone" and milestone_id:
        for ms in (goal.get("milestones") or []):
            if str(ms.get("id")) == str(milestone_id):
                ms["status"] = "pending" if ms.get("status") == "done" else "done"
                break
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    else:
        raise ValueError(f"Unsupported goal control action: {action}")

    return state
