"""
Help & Playbook + Dedicated Help Chat Assistant API (`NexusDesk Guide`).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from services.help_assistant import (
    ask_help_assistant,
    get_help_config,
    get_sanitized_runtime_snapshot,
    get_selectable_help_agents,
    load_help_kb,
    save_help_config,
)

router = APIRouter(tags=["help_assistant"])


class HelpConfigRequest(BaseModel):
    agent_id: Optional[str] = ""
    agent_name: Optional[str] = ""
    include_diagnostics: Optional[bool] = None


class HelpChatRequest(BaseModel):
    message: str
    history: Optional[List[Dict[str, str]]] = None
    agent_id: Optional[str] = None
    include_diagnostics: bool = True


@router.get("/api/help/kb")
def api_get_help_kb():
    return load_help_kb()


@router.get("/api/help/agents")
def api_get_help_agents():
    agents = get_selectable_help_agents()
    cfg = get_help_config()
    return {
        "agents": agents,
        "selected": cfg,
        "snapshot": get_sanitized_runtime_snapshot(),
    }


@router.post("/api/help/config")
def api_save_help_config(req: HelpConfigRequest):
    cfg = save_help_config(
        agent_id=req.agent_id or "",
        agent_name=req.agent_name or "",
        include_diagnostics=req.include_diagnostics,
    )
    return {"status": "ok", "selected": cfg}


@router.post("/api/help/chat")
async def api_help_chat(req: HelpChatRequest):
    try:
        return await ask_help_assistant(
            question=req.message,
            history=req.history,
            agent_ref=req.agent_id,
            include_diagnostics=req.include_diagnostics,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
