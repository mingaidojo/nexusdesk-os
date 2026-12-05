"""
NexusDesk Native Endpoint Agent Runtime Package (BL-EVO-45)
"""

from services.native_agent.spawner import (
    NATIVE_AGENTS_FILE,
    NATIVE_PROVIDER_PRESETS,
    NATIVE_SESSIONS_DIR,
    NATIVE_TOOL_CATALOG,
    OSS_CORE_TOOLS,
    PRO_TOOLS,
    create_native_agent,
    delete_native_agent,
    discover_endpoint_models,
    get_native_agent,
    get_native_provider_presets,
    list_native_agents,
    normalize_endpoint_base_url,
    resolve_native_api_key,
    test_native_endpoint,
    update_native_agent,
)
from services.native_agent.loop import (
    ACTIVE_NATIVE_TASKS,
    cancel_native_tasks,
    clear_native_session,
    has_active_native_task,
    run_native_turn,
)
from services.native_agent.tools import (
    get_ephemeral_subagents,
)

__all__ = [
    "NATIVE_AGENTS_FILE",
    "NATIVE_PROVIDER_PRESETS",
    "NATIVE_SESSIONS_DIR",
    "NATIVE_TOOL_CATALOG",
    "OSS_CORE_TOOLS",
    "PRO_TOOLS",
    "ACTIVE_NATIVE_TASKS",
    "create_native_agent",
    "update_native_agent",
    "delete_native_agent",
    "get_native_agent",
    "list_native_agents",
    "resolve_native_api_key",
    "discover_endpoint_models",
    "test_native_endpoint",
    "run_native_turn",
    "cancel_native_tasks",
    "has_active_native_task",
    "clear_native_session",
    "get_ephemeral_subagents",
]
