"""
NexusDesk Outbound Gateways & Omnichannel Brain Package
=======================================================
Re-exports all public gateway functions and constants for backward compatibility
with `from services import gateways` and `from services.gateways import ...`.
"""

from services.gateways.briefings import (
    _extract_concise_reply,
    _extract_deliverable_files,
    describe_image_attachment,
    generate_global_briefing,
    generate_room_briefing,
    get_gateways_prompt_summary,
    get_omnichannel_options,
    list_all_war_rooms_formatted,
    parse_navigation_intent,
    resolve_war_room_target,
)
from services.gateways.inbound import (
    mirror_agent_turn_to_omnichannel,
    process_omnichannel_inbound,
    telegram_inbound_watcher,
)
from services.gateways.pairing import (
    confirm_whatsapp_qr_pairing,
    detect_telegram_operator_chat,
    disconnect_whatsapp_qr,
    generate_telegram_qr,
    generate_whatsapp_qr,
)
from services.gateways.store import (
    DEDUPE_SECONDS,
    DEFAULTS,
    ESCALATION_EVENTS,
    GATEWAYS_FILE,
    MASK,
    OMNICHANNEL_SESSIONS_FILE,
    SECRET_FIELDS,
    WHATSAPP_SESSION_FILE,
    get_omnichannel_session,
    load_gateways,
    public_view,
    set_omnichannel_session,
    update_gateways,
)
from services.gateways.transports import (
    escalate_event,
    get_room_display_name,
    notify_operator,
    send_outbound_from_agent,
    send_test,
)

__all__ = [
    # store
    "DEDUPE_SECONDS", "DEFAULTS", "ESCALATION_EVENTS", "GATEWAYS_FILE",
    "MASK", "OMNICHANNEL_SESSIONS_FILE", "SECRET_FIELDS", "WHATSAPP_SESSION_FILE",
    "get_omnichannel_session", "load_gateways", "public_view",
    "set_omnichannel_session", "update_gateways",
    # pairing
    "confirm_whatsapp_qr_pairing", "detect_telegram_operator_chat",
    "disconnect_whatsapp_qr", "generate_telegram_qr", "generate_whatsapp_qr",
    # transports
    "escalate_event", "get_room_display_name", "notify_operator",
    "send_outbound_from_agent", "send_test",
    # briefings
    "_extract_concise_reply", "_extract_deliverable_files",
    "describe_image_attachment", "generate_global_briefing", "generate_room_briefing",
    "get_gateways_prompt_summary", "get_omnichannel_options",
    "list_all_war_rooms_formatted", "parse_navigation_intent", "resolve_war_room_target",
    # inbound
    "mirror_agent_turn_to_omnichannel", "process_omnichannel_inbound",
    "telegram_inbound_watcher",
]
