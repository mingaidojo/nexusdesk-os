"""
NexusDesk War Room Mission, Autonomous /goal & /plan Approval Gate Routes (BL-WAR-62 Phase 3)
=============================================================================================
Isolated sub-router mounted under `routers/war_room/__init__.py`.
"""

import uuid
import time
from fastapi import APIRouter, HTTPException

from core.config import broadcast_event
from schemas.models import (
    WarRoomGoalControlRequest,
    WarRoomGoalStartRequest,
    WarRoomPlanApproveRequest,
    WarRoomPlanDraftRequest,
    WarRoomPlanUpdateRequest,
)
from services.war_room.context_engine import get_room_context_inspector_payload
from services.war_room.execution import append_war_room_message, get_room_file, read_war_room_history
from services.war_room.goal_runner import (
    HARD_MAX_GOAL_TURNS,
    _default_plan_state,
    _normalize_milestones,
    broadcast_mission_update,
    control_goal_loop,
    draft_room_plan,
    load_room_mission_state,
    save_room_mission_state,
    start_goal_loop,
)

router = APIRouter(tags=["war_room_goals"])


@router.get("/api/war-room/rooms/{room_id}/mission")
def get_war_room_mission(room_id: str):
    """Returns current Goal state, Plan approval gate state, and lightweight context utilization."""
    rid = (room_id or "general").strip()
    state = load_room_mission_state(rid)
    msgs = read_war_room_history(rid, limit=0)
    ctx_info = get_room_context_inspector_payload(rid, msgs, get_room_file(rid))
    return {
        "room_id": rid,
        "goal": state["goal"],
        "plan": state["plan"],
        "context_pct": ctx_info.get("context_pct", 0),
        "compaction_mode": ctx_info.get("compaction_mode", "none"),
        "total_messages": ctx_info.get("total_messages", 0),
    }


@router.post("/api/war-room/rooms/{room_id}/goal/start")
async def start_war_room_goal(room_id: str, req: WarRoomGoalStartRequest):
    """Starts an autonomous `/goal` mission loop with hard turn cap & 2-strike auto-pause."""
    rid = (room_id or "general").strip()
    try:
        state = await start_goal_loop(
            room_id=rid,
            objective=req.objective,
            milestones=req.milestones,
            verify_cmd=req.verify_cmd or "",
            max_turns=req.max_turns or 10,
        )
        return {"status": "started", "goal": state["goal"], "plan": state["plan"]}
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.post("/api/war-room/rooms/{room_id}/goal/control")
async def control_war_room_goal(room_id: str, req: WarRoomGoalControlRequest):
    """Pauses, resumes, stops, resets, or toggles a milestone on a room's `/goal`."""
    rid = (room_id or "general").strip()
    try:
        state = await control_goal_loop(
            room_id=rid,
            action=req.action,
            milestone_id=req.milestone_id,
            max_turns=req.max_turns,
        )
        return {"status": "ok", "goal": state["goal"], "plan": state["plan"]}
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.post("/api/war-room/rooms/{room_id}/plan/draft")
async def draft_war_room_plan(room_id: str, req: WarRoomPlanDraftRequest):
    """Drafts a structured milestone plan for operator approval BEFORE any tool execution."""
    rid = (room_id or "general").strip()
    try:
        state = await draft_room_plan(
            room_id=rid,
            objective=req.objective,
            verify_cmd=req.verify_cmd or "",
            max_turns=req.max_turns or 10,
        )
        return {"status": "drafted", "goal": state["goal"], "plan": state["plan"]}
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.put("/api/war-room/rooms/{room_id}/plan")
async def update_war_room_plan(room_id: str, req: WarRoomPlanUpdateRequest):
    """Allows the operator to edit drafted plan steps, verify gate, or turn budget before approving."""
    rid = (room_id or "general").strip()
    state = load_room_mission_state(rid)
    plan = state["plan"]
    if req.objective is not None and req.objective.strip():
        plan["objective"] = req.objective.strip()
        plan["title"] = plan["objective"][:96]
    if req.steps is not None:
        plan["steps"] = _normalize_milestones(req.steps)
    if req.verify_cmd is not None:
        plan["verify_cmd"] = req.verify_cmd.strip()[:300]
    if req.max_turns is not None:
        plan["max_turns"] = max(1, min(int(req.max_turns), HARD_MAX_GOAL_TURNS))
    save_room_mission_state(rid, state)
    await broadcast_mission_update(rid, state)
    return {"status": "updated", "goal": state["goal"], "plan": state["plan"]}


@router.post("/api/war-room/rooms/{room_id}/plan/approve")
async def approve_or_reject_war_room_plan(room_id: str, req: WarRoomPlanApproveRequest):
    """Approves a drafted plan (promoting it into `/goal` or dismissing it)."""
    rid = (room_id or "general").strip()
    state = load_room_mission_state(rid)
    plan = state["plan"]
    act = (req.action or "approve").strip().lower()

    if act in ("reject", "dismiss", "clear"):
        state["plan"] = _default_plan_state()
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
        return {"status": "rejected", "goal": state["goal"], "plan": state["plan"]}

    if not plan.get("objective"):
        raise HTTPException(status_code=400, detail="No drafted plan to approve")

    if req.steps is not None:
        plan["steps"] = _normalize_milestones(req.steps)
    if req.verify_cmd is not None:
        plan["verify_cmd"] = req.verify_cmd.strip()[:300]
    if req.max_turns is not None:
        plan["max_turns"] = max(1, min(int(req.max_turns), HARD_MAX_GOAL_TURNS))

    plan["status"] = "approved"
    save_room_mission_state(rid, state)

    if (req.mode or "goal").strip().lower() == "goal":
        updated_state = await start_goal_loop(
            room_id=rid,
            objective=plan["objective"],
            milestones=plan.get("steps") or [],
            verify_cmd=plan.get("verify_cmd") or "",
            max_turns=int(plan.get("max_turns") or 10),
        )
        return {"status": "approved_and_started", "goal": updated_state["goal"], "plan": updated_state["plan"]}

    # Lightweight approve-only (posts approved checklist without starting autonomous loop)
    ack_msg = {
        "id": str(uuid.uuid4()),
        "room_id": rid,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": f"✅ **Plan Approved** — *{plan['objective']}* ({len(plan.get('steps') or [])} steps ready).",
        "timestamp": time.time(),
        "mission_meta": {"event": "plan_approved"},
    }
    append_war_room_message(ack_msg, room_id=rid)
    await broadcast_event("war_room_message", ack_msg)
    await broadcast_mission_update(rid, state)
    return {"status": "approved", "goal": state["goal"], "plan": state["plan"]}
