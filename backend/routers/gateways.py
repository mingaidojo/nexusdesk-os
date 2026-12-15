"""
Outbound Gateways API (BL-SYS-01): Telegram / Email / Webhook delivery channels for operator escalation.
Secrets are masked on read; see services/gateways.py.
"""

from fastapi import APIRouter, HTTPException, Request

from services import gateways as gw

router = APIRouter(tags=["gateways"])


@router.get("/api/system/gateways")
def get_gateways():
    return gw.public_view()


@router.post("/api/system/gateways")
async def save_gateways(req: Request):
    body = await req.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    try:
        return {"status": "ok", "gateways": gw.update_gateways(body)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/api/system/gateways/{channel}/test")
async def test_gateway(channel: str):
    try:
        return await gw.send_test(channel)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/api/system/gateways/whatsapp/qr")
def get_whatsapp_qr():
    """Generates pairing QR code for WhatsApp Web linking."""
    return gw.generate_whatsapp_qr()


@router.post("/api/system/gateways/whatsapp/qr/pair")
async def pair_whatsapp_qr(req: Request):
    """Confirms WhatsApp QR pairing status from live bridge or phone number."""
    body = {}
    try:
        body = await req.json()
    except Exception:
        pass
    phone = (body.get("phone") or "").strip()
    return gw.confirm_whatsapp_qr_pairing(phone)


@router.post("/api/system/gateways/whatsapp/qr/disconnect")
def disconnect_whatsapp_qr():
    return gw.disconnect_whatsapp_qr()


@router.post("/api/system/gateways/telegram/qr")
async def generate_telegram_qr(req: Request):
    """Generates deep link and QR code for Telegram Bot."""
    body = {}
    try:
        body = await req.json()
    except Exception:
        pass
    token = (body.get("bot_token") or body.get("token") or "").strip()
    try:
        return await gw.generate_telegram_qr(token=token or None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/system/gateways/telegram/detect-chat")
async def detect_telegram_chat(req: Request):
    """Detects operator chat_id from recent bot interactions (/start)."""
    body = {}
    try:
        body = await req.json()
    except Exception:
        pass
    token = (body.get("bot_token") or body.get("token") or "").strip()
    try:
        return await gw.detect_telegram_operator_chat(token=token or None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/system/gateways/dispatch")
async def dispatch_gateway_message(req: Request):
    """Allows agents, CLI scripts, or tasks to dispatch outbound messages directly."""
    body = await req.json()
    channel = (body.get("channel") or "whatsapp").strip().lower()
    message = (body.get("message") or body.get("text") or "").strip()
    agent_name = (body.get("agent_name") or "Agent").strip()
    recipient = (body.get("recipient") or "").strip() or None
    room_id = (body.get("room_id") or "").strip() or None
    file_path = (body.get("file_path") or body.get("file") or "").strip() or None

    if not message and not file_path:
        raise HTTPException(status_code=400, detail="Field 'message' or 'file_path' is required")
    try:
        res = gw.send_outbound_from_agent(channel, message, agent_name, room_id, recipient, file_path=file_path)
        return {"status": "ok", "result": res}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/system/gateways/omnichannel/options")
def get_omnichannel_options():
    """Returns available agents, LLMs, and War Rooms for configuring the Omnichannel Brain."""
    return gw.get_omnichannel_options()


@router.post("/api/system/gateways/inbound")
async def handle_omnichannel_inbound(req: Request):
    """Unified inbound webhook endpoint for any omnichannel gateway (whatsapp, telegram, email, webhook)."""
    body = await req.json()
    channel = (body.get("channel") or "webhook").strip().lower()
    sender_id = (body.get("sender_id") or body.get("phone") or body.get("chat_id") or body.get("email") or "operator").strip()
    text = (body.get("text") or body.get("message") or body.get("body") or "").strip()
    sender_label = (body.get("sender_label") or "").strip() or None
    return await gw.process_omnichannel_inbound(channel, sender_id, text, sender_label=sender_label)


@router.post("/api/system/gateways/whatsapp/inbound")
async def handle_whatsapp_inbound(req: Request):
    """Handles incoming instructions from WhatsApp mobile device via the unified Omnichannel pipeline."""
    body = await req.json()
    phone = (body.get("phone") or "").strip().replace("+", "").replace(" ", "").replace("-", "")
    text = (body.get("text") or "").strip()
    return await gw.process_omnichannel_inbound("whatsapp", phone, text, sender_label="Operator (WhatsApp)")
