"""
NexusDesk Native Endpoint Agents REST API Router (BL-EVO-45)
============================================================
Exposes CRUD, endpoint connectivity/tool-calling verification, live /models discovery,
and Pro ephemeral sub-agent swarm inspection under `/api/native-agents`.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from core.config import broadcast_event, get_edition_capabilities
from services.native_agent import (
    NATIVE_TOOL_CATALOG,
    clear_native_session,
    create_native_agent,
    delete_native_agent,
    discover_endpoint_models,
    get_ephemeral_subagents,
    get_native_agent,
    get_native_provider_presets,
    list_native_agents,
    test_native_endpoint,
    update_native_agent,
)

router = APIRouter(prefix="/api/native-agents", tags=["native_agents"])


class SmartRouterConfig(BaseModel):
    enabled: bool = False
    fast_model: str = ""
    fast_base_url: str = ""
    fast_api_key_env: str = ""
    fallback_models: List[str] = Field(default_factory=list)


class NativeAgentCreateRequest(BaseModel):
    id: Optional[str] = None
    name: str
    role: str = "Autonomous Endpoint Specialist"
    provider: str = "custom"
    protocol: str = "openai"
    base_url: str
    model: str
    api_key_env: str = ""
    api_key: str = ""
    system_prompt: str = ""
    allowed_tools: Optional[List[str]] = None
    max_context_tokens: int = 128000
    compaction_threshold: float = 0.80
    max_steps: int = 30
    temperature: float = 0.2
    color: str = "#06b6d4"
    theme: str = "native"
    voice_id: str = "en-US-GuyNeural"
    voice_gender: Optional[str] = None
    voice_pitch: float = 1.0
    voice_rate: float = 1.0
    workspace_dir: Optional[str] = None
    fleet: str = "native"
    allow_subagents: bool = False
    smart_router: Optional[SmartRouterConfig] = None
    sandbox_mode: str = "host_sandbox"
    docker_image: str = "python:3.11-slim"


class NativeAgentUpdateRequest(BaseModel):
    name: Optional[str] = None
    role: Optional[str] = None
    provider: Optional[str] = None
    protocol: Optional[str] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_key_env: Optional[str] = None
    api_key: Optional[str] = None
    clear_api_key: bool = False
    system_prompt: Optional[str] = None
    allowed_tools: Optional[List[str]] = None
    max_context_tokens: Optional[int] = None
    compaction_threshold: Optional[float] = None
    max_steps: Optional[int] = None
    temperature: Optional[float] = None
    color: Optional[str] = None
    theme: Optional[str] = None
    voice_id: Optional[str] = None
    voice_gender: Optional[str] = None
    voice_pitch: Optional[float] = None
    voice_rate: Optional[float] = None
    workspace_dir: Optional[str] = None
    fleet: Optional[str] = None
    allow_subagents: Optional[bool] = None
    smart_router: Optional[SmartRouterConfig] = None
    sandbox_mode: Optional[str] = None
    docker_image: Optional[str] = None


class EndpointProbeRequest(BaseModel):
    base_url: str
    model: Optional[str] = ""
    protocol: str = "openai"
    api_key_env: str = ""
    api_key: str = ""
    verify_tool_calling: bool = True


@router.get("")
async def api_list_native_agents():
    """List all registered native endpoint agents plus edition caps, presets, and tool catalog."""
    caps = get_edition_capabilities()
    agents = list_native_agents(include_secrets=False)
    return {
        "agents": agents,
        "count": len(agents),
        "edition": caps["edition"],
        "edition_info": caps,
        "presets": get_native_provider_presets(),
        "tools_catalog": NATIVE_TOOL_CATALOG,
        "active_subagents": get_ephemeral_subagents(limit=15),
    }


@router.get("/swarm/active")
async def api_get_ephemeral_swarm():
    """Return active and recent ephemeral sub-agents spawned via spawn_subagent."""
    return {"subagents": get_ephemeral_subagents(limit=30)}


@router.get("/{agent_id}")
async def api_get_native_agent(agent_id: str):
    ag = get_native_agent(agent_id, include_secrets=False)
    if not ag:
        raise HTTPException(status_code=404, detail=f"Native agent '{agent_id}' not found.")
    return {"agent": ag}


@router.post("")
async def api_create_native_agent(req: NativeAgentCreateRequest):
    payload = req.model_dump()
    if req.smart_router is not None:
        payload["smart_router"] = req.smart_router.model_dump()
    try:
        agent, notices = create_native_agent(payload)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    await broadcast_event("native_agent_spawned", {"agent": agent})
    await broadcast_event("agent_created", {"agent": agent, "instance": "native"})
    return {"status": "created", "agent": agent, "notices": notices}


@router.put("/{agent_id}")
async def api_update_native_agent(agent_id: str, req: NativeAgentUpdateRequest):
    payload = req.model_dump(exclude_none=True)
    if req.smart_router is not None:
        payload["smart_router"] = req.smart_router.model_dump()
    try:
        agent, notices = update_native_agent(agent_id, payload)
    except KeyError as ke:
        raise HTTPException(status_code=404, detail=str(ke))
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    await broadcast_event("native_agent_updated", {"agent": agent})
    await broadcast_event("agent_updated", {"agent": agent, "instance": "native"})
    return {"status": "updated", "agent": agent, "notices": notices}


@router.delete("/{agent_id}")
async def api_delete_native_agent(agent_id: str):
    try:
        removed = delete_native_agent(agent_id)
    except KeyError as ke:
        raise HTTPException(status_code=404, detail=str(ke))
    clear_native_session(agent_id)
    await broadcast_event("native_agent_deleted", {"agent": removed})
    return {"status": "deleted", "agent": removed}


@router.post("/{agent_id}/clear-session")
async def api_clear_native_session(agent_id: str):
    removed = clear_native_session(agent_id)
    return {"status": "cleared", "agent_id": agent_id, "sessions_removed": removed}


@router.post("/discover-models")
async def api_discover_models(req: EndpointProbeRequest):
    """Fetch available models from an OpenAI-compatible or Anthropic endpoint."""
    res = await discover_endpoint_models(
        base_url=req.base_url,
        protocol=req.protocol,
        api_key_env=req.api_key_env,
        api_key=req.api_key,
    )
    return res


@router.post("/test-endpoint")
async def api_test_endpoint(req: EndpointProbeRequest):
    """Test endpoint reachability, latency, and optional tool-calling support."""
    if not req.model or not req.model.strip():
        return await discover_endpoint_models(
            base_url=req.base_url,
            protocol=req.protocol,
            api_key_env=req.api_key_env,
            api_key=req.api_key,
        )
    return await test_native_endpoint(
        base_url=req.base_url,
        model=req.model,
        protocol=req.protocol,
        api_key_env=req.api_key_env,
        api_key=req.api_key,
        verify_tool_calling=req.verify_tool_calling,
    )
