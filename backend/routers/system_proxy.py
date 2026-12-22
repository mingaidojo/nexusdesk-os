"""
Outbound Proxy Pool & Residential Routing API Router (BL-SYS-12).
Exposes GET/PUT /api/system/proxy and POST /api/system/proxy/test.
"""
from __future__ import annotations

import asyncio
from typing import Any, Dict, Optional
from fastapi import APIRouter, HTTPException, Request

from services.proxy_config import (
    get_next_proxy_payload,
    load_proxy_config,
    reset_proxy_metrics,
    save_proxy_config,
    test_proxy_profile,
)

router = APIRouter(tags=["system-proxy"])

_LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}


@router.get("/api/system/proxy")
async def get_system_proxy():
    return load_proxy_config(include_secrets=False)


@router.put("/api/system/proxy")
async def put_system_proxy(payload: Dict[str, Any]):
    try:
        saved = save_proxy_config(payload or {})
        return {"status": "ok", "config": saved}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/api/system/proxy/test")
async def post_test_system_proxy(payload: Dict[str, Any]):
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid proxy profile payload")
    result = await asyncio.to_thread(test_proxy_profile, payload)
    return result


@router.get("/api/system/proxy/next")
async def get_next_system_proxy(
    request: Request,
    room_id: Optional[str] = None,
    failed_id: Optional[str] = None,
):
    client_host = (request.client.host if request.client else "").strip().lower()
    if client_host not in _LOOPBACK_HOSTS:
        raise HTTPException(status_code=403, detail="Localhost-only endpoint (127.0.0.1 / ::1).")
    return get_next_proxy_payload(room_id=room_id, failed_id=failed_id)


@router.post("/api/system/proxy/metrics/reset")
async def post_reset_proxy_metrics():
    reset_proxy_metrics()
    return {"status": "ok", "config": load_proxy_config(include_secrets=False)}
