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
    history: Optional[List[Dict[str, Any]]] = None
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


class HelpExportTableRequest(BaseModel):
    headers: List[str]
    rows: List[List[str]]
    filename: Optional[str] = "nexusdesk_guide_table"


@router.post("/api/help/export-xlsx")
def api_help_export_xlsx(req: HelpExportTableRequest):
    """Export a rendered Help Guide Markdown table to a real .xlsx workbook."""
    import io
    import re
    from fastapi.responses import StreamingResponse
    try:
        import openpyxl
        from openpyxl.styles import Font, PatternFill
    except ImportError:
        raise HTTPException(status_code=501, detail="openpyxl is not installed on this host. Use CSV export instead.")

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "NexusDesk Guide"

    header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    header_font = Font(bold=True, color="34D399")
    if req.headers:
        ws.append([str(h) for h in req.headers])
        for col_idx in range(1, len(req.headers) + 1):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
    for r in req.rows:
        ws.append([str(c) for c in r])

    for col in ws.columns:
        max_len = max((len(str(c.value or "")) for c in col), default=10)
        ws.column_dimensions[col[0].column_letter].width = min(max(max_len + 3, 12), 55)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    safe_name = re.sub(r"[^a-zA-Z0-9_\-]", "_", (req.filename or "nexusdesk_guide_table"))[:48] or "nexusdesk_guide_table"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.xlsx"'},
    )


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
