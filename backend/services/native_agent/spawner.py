"""
NexusDesk Native Endpoint Agent Registry, Spawner & Endpoint Diagnostics (BL-EVO-45)
====================================================================================
Manages user-spawned native LLM endpoint agents persisted in `backend/data/native_agents.json`
without requiring host Linux users or external CLI installations.

Includes:
  - Automatic Endpoint Base URL normalizer (strips accidental `/chat/completions`, `/models`, etc.)
  - Hermes Provider Credential & Model Cache Bridge (`~/.hermes/.env`, `config.yaml`,
    and `provider_models_cache.json`) so existing NVIDIA NIM, Abacus RouteLLM, OpenRouter, Groq,
    and Cloudflare keys work out-of-the-box.
  - Open-Core OSS vs. Pro edition gating.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
import yaml

from core.config import (
    DATA_DIR,
    get_edition_capabilities,
    get_env_value,
    get_workspace_locations,
    repair_directory_multi_engine_permissions,
    resolve_hermes_home_dir,
)

NATIVE_AGENTS_FILE = DATA_DIR / "native_agents.json"
NATIVE_SESSIONS_DIR = DATA_DIR / "native_sessions"
NATIVE_SESSIONS_DIR.mkdir(parents=True, exist_ok=True)

HERMES_HOME_DIR = resolve_hermes_home_dir()
HERMES_ENV_FILE = HERMES_HOME_DIR / ".env"
HERMES_CONFIG_FILE = HERMES_HOME_DIR / "config.yaml"
HERMES_MODELS_CACHE_FILE = HERMES_HOME_DIR / "provider_models_cache.json"

# Provider presets for 1-click UI setup
NATIVE_PROVIDER_PRESETS: List[Dict[str, Any]] = [
    {
        "id": "nvidia",
        "label": "NVIDIA NIM",
        "protocol": "openai",
        "base_url": "https://integrate.api.nvidia.com/v1",
        "api_key_env": "NVIDIA_API_KEY",
        "default_model": "nvidia/nemotron-3-ultra-550b-a55b",
        "key_required": True,
    },
    {
        "id": "abacus",
        "label": "Abacus RouteLLM",
        "protocol": "openai",
        "base_url": "https://routellm.abacus.ai/v1",
        "api_key_env": "ABACUS_API_KEY",
        "default_model": "gemini-3.8-flash",
        "key_required": True,
    },
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "protocol": "openai",
        "base_url": "https://openrouter.ai/api/v1",
        "api_key_env": "OPENROUTER_API_KEY",
        "default_model": "deepseek/deepseek-v4.1-flash",
        "key_required": True,
    },
    {
        "id": "groq",
        "label": "Groq",
        "protocol": "openai",
        "base_url": "https://api.groq.com/openai/v1",
        "api_key_env": "GROQ_API_KEY",
        "default_model": "openai/gpt-oss-120b",
        "key_required": True,
    },
    {
        "id": "ollama",
        "label": "Ollama (Local)",
        "protocol": "openai",
        "base_url": "http://127.0.0.1:11434/v1",
        "api_key_env": "",
        "default_model": "qwen2.5-coder:32b",
        "key_required": False,
    },
    {
        "id": "vllm",
        "label": "vLLM / SGLang",
        "protocol": "openai",
        "base_url": "http://127.0.0.1:8000/v1",
        "api_key_env": "VLLM_API_KEY",
        "default_model": "Qwen/Qwen2.5-Coder-32B-Instruct",
        "key_required": False,
    },
    {
        "id": "anthropic",
        "label": "Anthropic API",
        "protocol": "anthropic",
        "base_url": "https://api.anthropic.com",
        "api_key_env": "ANTHROPIC_API_KEY",
        "default_model": "claude-sonnet-4-5",
        "key_required": True,
    },
    {
        "id": "openai",
        "label": "OpenAI / Azure",
        "protocol": "openai",
        "base_url": "https://api.openai.com/v1",
        "api_key_env": "OPENAI_API_KEY",
        "default_model": "gpt-4.1",
        "key_required": True,
    },
    {
        "id": "nexus_gateway",
        "label": "Nexus AI Gateway",
        "protocol": "openai",
        "base_url": "http://127.0.0.1:3800/v1",
        "api_key_env": "NEXUS_GATEWAY_API_KEY",
        "default_model": "auto",
        "key_required": False,
    },
    {
        "id": "custom",
        "label": "Custom OpenAI-Compatible",
        "protocol": "openai",
        "base_url": "",
        "api_key_env": "",
        "default_model": "",
        "key_required": False,
    },
]

# Core OSS tools vs Pro tools
OSS_CORE_TOOLS: List[str] = [
    "run_bash",
    "edit_file",
    "read_file",
    "write_file",
    "glob_files",
    "ripgrep_search",
    "web_fetch",
]

PRO_TOOLS: List[str] = [
    "spawn_subagent",
]

NATIVE_TOOL_CATALOG: List[Dict[str, Any]] = [
    {"id": "run_bash", "label": "run_bash", "desc": "Async shell subprocess in sandbox", "tier": "oss", "default": True},
    {"id": "edit_file", "label": "edit_file", "desc": "Surgical str_replace diff editor", "tier": "oss", "default": True},
    {"id": "read_file", "label": "read_file", "desc": "Line-numbered workspace file reader", "tier": "oss", "default": True},
    {"id": "write_file", "label": "write_file", "desc": "Create or overwrite files atomically", "tier": "oss", "default": True},
    {"id": "glob_files", "label": "glob_files", "desc": "Fast recursive file glob discovery", "tier": "oss", "default": True},
    {"id": "ripgrep_search", "label": "ripgrep_search", "desc": "Fast regex search via ripgrep", "tier": "oss", "default": True},
    {"id": "web_fetch", "label": "web_fetch", "desc": "Fetch live web pages & API docs", "tier": "oss", "default": True},
    {"id": "spawn_subagent", "label": "spawn_subagent", "desc": "Spawn ephemeral parallel worker agents", "tier": "pro", "default": False},
]

_HERMES_SECRETS_CACHE: Dict[str, Any] = {"ts": 0.0, "env": {}, "providers": {}, "url_to_key": {}}


def normalize_endpoint_base_url(raw_url: str, protocol: str = "openai") -> str:
    """
    Sanitize an endpoint URL so users pasting full chat/messages/models URLs
    (e.g. `https://integrate.api.nvidia.com/v1/chat/completions`) get the clean
    API root (`https://integrate.api.nvidia.com/v1`).
    """
    u = (raw_url or "").strip()
    if not u:
        return ""
    # Strip query string or fragment if accidentally pasted
    u = u.split("?", 1)[0].split("#", 1)[0].rstrip("/")

    # Strip known action suffixes while preserving /v1 when appropriate
    suffixes = (
        "/chat/completions",
        "/completions",
        "/responses",
        "/models",
        "/embeddings",
    )
    lower = u.lower()
    for sfx in suffixes:
        if lower.endswith(sfx):
            u = u[: -len(sfx)].rstrip("/")
            lower = u.lower()
            break

    if protocol == "anthropic":
        if lower.endswith("/v1/messages"):
            u = u[: -len("/v1/messages")].rstrip("/")
        elif lower.endswith("/messages"):
            u = u[: -len("/messages")].rstrip("/")

    return u


def _safe_read_file_text(path: Path) -> str:
    try:
        if path.exists():
            return path.read_text(encoding="utf-8", errors="ignore")
    except PermissionError:
        pass
    except Exception:
        return ""
    from core.platform_compat import is_linux_multiuser
    if not is_linux_multiuser():
        return ""
    try:
        res = subprocess.run(
            ["sudo", "-n", "cat", str(path)],
            capture_output=True,
            text=True,
            timeout=2.0,
        )
        if res.returncode == 0:
            return res.stdout
    except Exception:
        pass
    return ""


def _get_hermes_secrets() -> Dict[str, Any]:
    """Load and cache API keys from the active Hermes `.env` and `config.yaml` (`providers:` block)."""
    now = time.time()
    if _HERMES_SECRETS_CACHE["ts"] and (now - _HERMES_SECRETS_CACHE["ts"] < 60.0):
        return _HERMES_SECRETS_CACHE

    env_map: Dict[str, str] = {}
    prov_map: Dict[str, str] = {}
    url_map: Dict[str, str] = {}

    env_txt = _safe_read_file_text(HERMES_ENV_FILE)
    for raw in env_txt.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k_clean = k.strip()
        v_clean = v.strip().strip("\"'")
        if k_clean and v_clean:
            env_map[k_clean] = v_clean

    cfg_txt = _safe_read_file_text(HERMES_CONFIG_FILE)
    if cfg_txt:
        try:
            cfg = yaml.safe_load(cfg_txt) or {}
            for p_name, p_val in (cfg.get("providers") or {}).items():
                if not isinstance(p_val, dict):
                    continue
                p_key = str(p_val.get("api_key") or "").strip()
                p_url = normalize_endpoint_base_url(str(p_val.get("base_url") or ""))
                if p_key:
                    p_id = str(p_name).strip().lower()
                    prov_map[p_id] = p_key
                    env_alias = f"{p_id.upper()}_API_KEY"
                    env_map.setdefault(env_alias, p_key)
                    if p_url:
                        url_map[p_url.lower()] = p_key
        except Exception:
            pass

    _HERMES_SECRETS_CACHE.update({
        "ts": now,
        "env": env_map,
        "providers": prov_map,
        "url_to_key": url_map,
    })
    return _HERMES_SECRETS_CACHE


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9_]+", "_", (name or "").strip().lower()).strip("_")
    return slug or f"native_{uuid.uuid4().hex[:6]}"


def _mask_secret(raw: str) -> str:
    if not raw:
        return ""
    s = str(raw).strip()
    if len(s) <= 8:
        return "••••"
    return f"{s[:4]}••••{s[-4:]}"


def _read_store() -> List[Dict[str, Any]]:
    if not NATIVE_AGENTS_FILE.exists():
        return []
    try:
        raw = json.loads(NATIVE_AGENTS_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("agents"), list):
            return raw["agents"]
        if isinstance(raw, list):
            return raw
    except Exception as e:
        print(f"[NATIVE_AGENT] Warning reading {NATIVE_AGENTS_FILE}: {e}")
    return []


def _write_store(agents_list: List[Dict[str, Any]]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema_version": 1,
        "updated_at": datetime.now().isoformat(),
        "agents": agents_list,
    }
    tmp = NATIVE_AGENTS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, NATIVE_AGENTS_FILE)


def get_native_workspaces_root() -> Path:
    from core.config import SHARED_ROOT
    locs = get_workspace_locations()
    root = Path(locs.get("shared_root") or SHARED_ROOT) / "native_agents"
    try:
        root.mkdir(parents=True, exist_ok=True)
        os.chmod(str(root), 0o777)
    except Exception:
        pass
    return root


def ensure_native_agent_workspace(agent_id: str, name: str, role: str) -> str:
    ws_dir = get_native_workspaces_root() / _slugify(agent_id)
    mem_dir = ws_dir / "memory"
    mem_dir.mkdir(parents=True, exist_ok=True)
    mem_file = mem_dir / "MEMORY.md"
    if not mem_file.exists():
        mem_file.write_text(
            f"# Long-Term Memory: {name}\n\n"
            f"- Engine: Native Autonomous Endpoint (`engine: \"native\"`)\n"
            f"- Handle: `{agent_id}`\n"
            f"- Role: {role}\n"
            f"- Provisioned: {datetime.now().strftime('%Y-%m-%d %H:%M')}\n\n"
            f"## Working Notes\n- Ready for autonomous operations.\n",
            encoding="utf-8",
        )
    repair_directory_multi_engine_permissions(ws_dir)
    return str(ws_dir)


def resolve_native_api_key(
    agent_cfg: Dict[str, Any],
    override_env: Optional[str] = None,
    override_key: Optional[str] = None,
    override_base_url: Optional[str] = None,
) -> str:
    """
    Resolve the active bearer/API key from:
      1. Direct inline override_key
      2. NexusDesk os.environ / `.env` via env var name
      3. Active Hermes `.env` & `config.yaml` via env var name
      4. Stored inline `agent_cfg["api_key"]`
      5. Hermes `config.yaml` provider match by base_url or provider ID
    """
    if override_key and str(override_key).strip():
        return str(override_key).strip()

    hermes_sec = _get_hermes_secrets()
    env_name = (override_env if override_env is not None else agent_cfg.get("api_key_env") or "").strip()
    if env_name:
        if env_name.startswith(("nvapi-", "sk-", "AIza", "gsk_", "xai-", "csk-")) or ("-" in env_name and len(env_name) > 24 and not env_name.isupper()):
            return env_name
        val = get_env_value(env_name, "")
        if val:
            return val
        h_val = hermes_sec["env"].get(env_name) or hermes_sec["env"].get(env_name.upper())
        if h_val:
            return h_val

    stored = str(agent_cfg.get("api_key") or "").strip()
    if stored:
        return stored

    # Match by base_url against Hermes providers
    b_url = normalize_endpoint_base_url(str(override_base_url or agent_cfg.get("base_url") or "")).lower()
    if b_url:
        if b_url in hermes_sec["url_to_key"]:
            return hermes_sec["url_to_key"][b_url]
        for known_host, prov_id in (
            ("integrate.api.nvidia.com", "nvidia"),
            ("routellm.abacus.ai", "abacus"),
            ("openrouter.ai", "openrouter"),
            ("api.groq.com", "groq"),
            ("gateway.ai.cloudflare.com", "cloudflare"),
        ):
            if known_host in b_url and hermes_sec["providers"].get(prov_id):
                return hermes_sec["providers"][prov_id]

    prov = str(agent_cfg.get("provider") or "").strip().lower()
    if prov and hermes_sec["providers"].get(prov):
        return hermes_sec["providers"][prov]

    # Local endpoints like Ollama / vLLM accept any non-empty placeholder for AsyncOpenAI
    return "nexusdesk-local"


def get_native_provider_presets() -> List[Dict[str, Any]]:
    """Return provider presets enriched with live `key_detected` status from NexusDesk or Hermes."""
    out: List[Dict[str, Any]] = []
    for p in NATIVE_PROVIDER_PRESETS:
        item = dict(p)
        resolved = resolve_native_api_key(
            {"provider": p["id"], "base_url": p["base_url"], "api_key_env": p["api_key_env"]}
        )
        has_key = bool(resolved and resolved != "nexusdesk-local")
        item["key_detected"] = has_key or (not p.get("key_required", True))
        item["key_masked"] = _mask_secret(resolved) if has_key else ""
        out.append(item)
    return out


def sanitize_native_agent_for_api(agent: Dict[str, Any]) -> Dict[str, Any]:
    """Return an API-safe copy with api_key masked and resolution status attached."""
    out = dict(agent)
    raw_key = str(out.pop("api_key", "") or "").strip()
    env_name = str(out.get("api_key_env") or "").strip()
    resolved = resolve_native_api_key(agent)
    has_resolved = bool(resolved and resolved != "nexusdesk-local")
    out["has_inline_api_key"] = bool(raw_key)
    out["api_key_masked"] = _mask_secret(raw_key or (resolved if has_resolved else ""))
    out["api_key_source"] = (
        "INLINE" if raw_key else (f"ENV:{env_name}" if (env_name and has_resolved) else ("HERMES_BRIDGE" if has_resolved else "NONE_LOCAL"))
    )
    return out


def list_native_agents(include_secrets: bool = False, fleet_key: Optional[str] = None) -> List[Dict[str, Any]]:
    raw = _read_store()
    if fleet_key:
        fk = fleet_key.strip().lower()
        raw = [
            a for a in raw
            if str(a.get("fleet") or "all").strip().lower() in ("all", "native", "", fk)
        ]
    if include_secrets:
        return [dict(a) for a in raw]
    return [sanitize_native_agent_for_api(a) for a in raw]


def get_native_agent(identifier: str, include_secrets: bool = False) -> Optional[Dict[str, Any]]:
    q = (identifier or "").strip().lower().lstrip("@")
    if not q:
        return None
    for a in _read_store():
        if str(a.get("id", "")).lower() == q or str(a.get("name", "")).lower() == q:
            return dict(a) if include_secrets else sanitize_native_agent_for_api(a)
    return None


def _normalize_tools(raw_tools: Optional[List[str]], is_pro: bool, allow_subagents: bool) -> List[str]:
    valid_ids = {t["id"] for t in NATIVE_TOOL_CATALOG}
    if not raw_tools:
        chosen = list(OSS_CORE_TOOLS)
    else:
        chosen = [str(t).strip() for t in raw_tools if str(t).strip() in valid_ids]
    if allow_subagents and is_pro and "spawn_subagent" not in chosen:
        chosen.append("spawn_subagent")
    if not is_pro:
        chosen = [t for t in chosen if t not in PRO_TOOLS]
    return chosen


def _enforce_pro_controls(payload: Dict[str, Any], caps: Dict[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
    """Apply Open-Core OSS vs. Pro gating and return normalized pro-settings + any downgrade notices."""
    is_pro = caps.get("edition") == "pro"
    notices: List[str] = []

    allow_subagents = bool(payload.get("allow_subagents", False))
    if allow_subagents and not is_pro:
        allow_subagents = False
        notices.append("Dynamic Sub-Agent Spawning requires NexusDesk Pro (disabled in OSS mode).")

    smart_router_raw = payload.get("smart_router") or {}
    smart_router = {
        "enabled": bool(smart_router_raw.get("enabled", False)) if is_pro else False,
        "fast_model": str(smart_router_raw.get("fast_model") or "").strip(),
        "fast_base_url": normalize_endpoint_base_url(str(smart_router_raw.get("fast_base_url") or "")),
        "fast_api_key_env": str(smart_router_raw.get("fast_api_key_env") or "").strip(),
        "fallback_models": [
            str(m).strip() for m in (smart_router_raw.get("fallback_models") or []) if str(m).strip()
        ][:4],
    }
    if smart_router_raw.get("enabled") and not is_pro:
        notices.append("Smart Cost-Tier & Failover Router requires NexusDesk Pro (disabled in OSS mode).")

    sandbox_mode = str(payload.get("sandbox_mode") or "host_sandbox").strip().lower()
    if sandbox_mode not in ("host_sandbox", "warroom_dir", "docker"):
        sandbox_mode = "host_sandbox"
    if sandbox_mode == "docker" and not is_pro:
        sandbox_mode = "host_sandbox"
        notices.append("Docker Container Sandbox requires NexusDesk Pro (fallback to host_sandbox).")

    docker_image = str(payload.get("docker_image") or "python:3.11-slim").strip() or "python:3.11-slim"

    return {
        "allow_subagents": allow_subagents,
        "smart_router": smart_router,
        "sandbox_mode": sandbox_mode,
        "docker_image": docker_image,
    }, notices


def create_native_agent(payload: Dict[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
    caps = get_edition_capabilities()
    existing = _read_store()

    max_agents = int(caps.get("limits", {}).get("max_native_agents", 0) or 0)
    if max_agents > 0 and len(existing) >= max_agents:
        raise ValueError(
            f"OSS edition limit reached: maximum {max_agents} native endpoint agents allowed "
            f"(currently {len(existing)}). Upgrade to NexusDesk Pro for unlimited native agents."
        )

    name = str(payload.get("name") or "").strip()
    if not name:
        raise ValueError("Agent name is required.")
    agent_id = _slugify(str(payload.get("id") or name))
    for a in existing:
        if str(a.get("id", "")).lower() == agent_id or str(a.get("name", "")).lower() == name.lower():
            raise ValueError(f"Native agent '{name}' (handle: @{agent_id}) already exists.")

    protocol = str(payload.get("protocol") or "openai").strip().lower()
    if protocol not in ("openai", "anthropic"):
        protocol = "openai"

    base_url = normalize_endpoint_base_url(str(payload.get("base_url") or ""), protocol=protocol)
    model = str(payload.get("model") or "").strip()
    if not base_url:
        raise ValueError("LLM Endpoint Base URL is required.")
    if not model:
        raise ValueError("Model Identifier is required.")

    role = str(payload.get("role") or "Autonomous Endpoint Specialist").strip()

    pro_cfg, notices = _enforce_pro_controls(payload, caps)
    is_pro = caps.get("edition") == "pro"
    allowed_tools = _normalize_tools(payload.get("allowed_tools"), is_pro, pro_cfg["allow_subagents"])

    ws_dir = str(payload.get("workspace_dir") or "").strip()
    if not ws_dir:
        ws_dir = ensure_native_agent_workspace(agent_id, name, role)
    else:
        Path(ws_dir).mkdir(parents=True, exist_ok=True)

    voice_id = str(payload.get("voice_id") or "en-US-GuyNeural").strip()
    voice_gender = str(payload.get("voice_gender") or ("female" if any(k in voice_id for k in ("Jenny", "Aria", "Ana", "Sonia")) else "male")).strip()

    record: Dict[str, Any] = {
        "id": agent_id,
        "name": name,
        "role": role,
        "engine": "native",
        "provider": str(payload.get("provider") or "custom").strip().lower(),
        "protocol": protocol,
        "base_url": base_url,
        "model": model,
        "api_key_env": str(payload.get("api_key_env") or "").strip(),
        "api_key": str(payload.get("api_key") or "").strip(),
        "system_prompt": str(payload.get("system_prompt") or "").strip()
        or f"You are {name}, an autonomous NexusDesk specialist focused on {role}. Use your tools methodically, verify every edit, and report verified facts.",
        "allowed_tools": allowed_tools,
        "max_context_tokens": max(4096, min(2000000, int(payload.get("max_context_tokens") or 128000))),
        "compaction_threshold": max(0.5, min(0.95, float(payload.get("compaction_threshold") or 0.80))),
        "max_steps": max(1, min(100, int(payload.get("max_steps") or 30))),
        "temperature": max(0.0, min(2.0, float(payload.get("temperature") if payload.get("temperature") is not None else 0.2))),
        "color": str(payload.get("color") or "#06b6d4").strip(),
        "theme": str(payload.get("theme") or "native").strip(),
        "voice": {
            "voiceName": voice_id,
            "gender": voice_gender,
            "pitch": float(payload.get("voice_pitch") or 1.0),
            "rate": float(payload.get("voice_rate") or 1.0),
        },
        "workspace_dir": ws_dir,
        "fleet": str(payload.get("fleet") or "native").strip(),
        "allow_subagents": pro_cfg["allow_subagents"],
        "smart_router": pro_cfg["smart_router"],
        "sandbox_mode": pro_cfg["sandbox_mode"],
        "docker_image": pro_cfg["docker_image"],
        "created_at": datetime.now().isoformat(),
        "updated_at": datetime.now().isoformat(),
    }

    existing.append(record)
    _write_store(existing)
    return sanitize_native_agent_for_api(record), notices


def update_native_agent(agent_id: str, payload: Dict[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
    caps = get_edition_capabilities()
    existing = _read_store()
    q = (agent_id or "").strip().lower()
    idx = next((i for i, a in enumerate(existing) if str(a.get("id", "")).lower() == q or str(a.get("name", "")).lower() == q), None)
    if idx is None:
        raise KeyError(f"Native agent '{agent_id}' not found.")

    cur = dict(existing[idx])
    merged_for_pro = {
        "allow_subagents": payload.get("allow_subagents", cur.get("allow_subagents", False)),
        "smart_router": payload.get("smart_router", cur.get("smart_router", {})),
        "sandbox_mode": payload.get("sandbox_mode", cur.get("sandbox_mode", "host_sandbox")),
        "docker_image": payload.get("docker_image", cur.get("docker_image", "python:3.11-slim")),
    }
    pro_cfg, notices = _enforce_pro_controls(merged_for_pro, caps)
    is_pro = caps.get("edition") == "pro"

    for field in ("name", "role", "provider", "protocol", "base_url", "model", "api_key_env", "system_prompt", "color", "theme", "workspace_dir", "fleet"):
        if field in payload and payload[field] is not None:
            val = str(payload[field]).strip()
            if field == "base_url":
                val = normalize_endpoint_base_url(val, protocol=str(payload.get("protocol") or cur.get("protocol") or "openai"))
            if val or field in ("api_key_env", "system_prompt"):
                cur[field] = val

    # Only overwrite inline api_key if explicitly provided non-empty, or explicitly cleared
    if payload.get("clear_api_key"):
        cur["api_key"] = ""
    elif payload.get("api_key") is not None and str(payload["api_key"]).strip():
        cur["api_key"] = str(payload["api_key"]).strip()

    if "allowed_tools" in payload and payload["allowed_tools"] is not None:
        cur["allowed_tools"] = _normalize_tools(payload["allowed_tools"], is_pro, pro_cfg["allow_subagents"])
    elif pro_cfg["allow_subagents"] and is_pro and "spawn_subagent" not in (cur.get("allowed_tools") or []):
        cur["allowed_tools"] = list(cur.get("allowed_tools") or OSS_CORE_TOOLS) + ["spawn_subagent"]
    elif not pro_cfg["allow_subagents"] and "spawn_subagent" in (cur.get("allowed_tools") or []):
        cur["allowed_tools"] = [t for t in cur.get("allowed_tools", []) if t != "spawn_subagent"]

    if payload.get("max_context_tokens") is not None:
        cur["max_context_tokens"] = max(4096, min(2000000, int(payload["max_context_tokens"])))
    if payload.get("compaction_threshold") is not None:
        cur["compaction_threshold"] = max(0.5, min(0.95, float(payload["compaction_threshold"])))
    if payload.get("max_steps") is not None:
        cur["max_steps"] = max(1, min(100, int(payload["max_steps"])))
    if payload.get("temperature") is not None:
        cur["temperature"] = max(0.0, min(2.0, float(payload["temperature"])))

    voice = dict(cur.get("voice") or {})
    if payload.get("voice_id"):
        voice["voiceName"] = str(payload["voice_id"]).strip()
    if payload.get("voice_gender"):
        voice["gender"] = str(payload["voice_gender"]).strip()
    if payload.get("voice_pitch") is not None:
        voice["pitch"] = float(payload["voice_pitch"])
    if payload.get("voice_rate") is not None:
        voice["rate"] = float(payload["voice_rate"])
    cur["voice"] = voice

    cur["allow_subagents"] = pro_cfg["allow_subagents"]
    cur["smart_router"] = pro_cfg["smart_router"]
    cur["sandbox_mode"] = pro_cfg["sandbox_mode"]
    cur["docker_image"] = pro_cfg["docker_image"]
    cur["updated_at"] = datetime.now().isoformat()

    existing[idx] = cur
    _write_store(existing)
    return sanitize_native_agent_for_api(cur), notices


def delete_native_agent(agent_id: str) -> Dict[str, Any]:
    existing = _read_store()
    q = (agent_id or "").strip().lower()
    kept = []
    removed = None
    for a in existing:
        if str(a.get("id", "")).lower() == q or str(a.get("name", "")).lower() == q:
            removed = a
        else:
            kept.append(a)
    if not removed:
        raise KeyError(f"Native agent '{agent_id}' not found.")
    _write_store(kept)
    return sanitize_native_agent_for_api(removed)


def _lookup_hermes_cached_models(clean_url: str) -> List[str]:
    """Fallback to active Hermes `provider_models_cache.json` if live `/models` fails or is blocked."""
    txt = _safe_read_file_text(HERMES_MODELS_CACHE_FILE)
    if not txt:
        return []
    try:
        cache = json.loads(txt)
        if not isinstance(cache, dict):
            return []
        u_low = clean_url.lower()
        candidates: List[str] = []
        for k, v in cache.items():
            k_low = str(k).lower()
            match = (
                (u_low and u_low in k_low)
                or ("integrate.api.nvidia.com" in u_low and "nvidia" in k_low)
                or ("routellm.abacus.ai" in u_low and "abacus" in k_low)
                or ("openrouter.ai" in u_low and "openrouter" in k_low)
                or ("api.groq.com" in u_low and "groq" in k_low)
            )
            if match:
                m_list = v.get("models", []) if isinstance(v, dict) else (v if isinstance(v, list) else [])
                for m in m_list:
                    mid = str(m.get("id") if isinstance(m, dict) else m).strip()
                    if mid and mid not in candidates:
                        candidates.append(mid)
        return candidates
    except Exception:
        return []


async def discover_endpoint_models(
    base_url: str,
    protocol: str = "openai",
    api_key_env: str = "",
    api_key: str = "",
    timeout: float = 12.0,
) -> Dict[str, Any]:
    """Ping an OpenAI-compatible or Anthropic endpoint and fetch its available model list."""
    clean_url = normalize_endpoint_base_url(base_url, protocol=protocol)
    if not clean_url:
        return {"ok": False, "error": "Base URL is empty.", "models": [], "latency_ms": 0}

    resolved_key = resolve_native_api_key(
        {},
        override_env=api_key_env,
        override_key=api_key,
        override_base_url=clean_url,
    )
    t0 = time.perf_counter()

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            if protocol == "anthropic":
                url = f"{clean_url}/v1/models" if not clean_url.endswith("/v1") else f"{clean_url}/models"
                headers = {
                    "x-api-key": resolved_key,
                    "anthropic-version": "2023-06-01",
                }
                resp = await client.get(url, headers=headers)
            else:
                url = f"{clean_url}/models"
                headers = {}
                if resolved_key and resolved_key != "nexusdesk-local":
                    headers["Authorization"] = f"Bearer {resolved_key}"
                resp = await client.get(url, headers=headers)

            latency_ms = int((time.perf_counter() - t0) * 1000)
            if resp.status_code >= 400:
                cached = _lookup_hermes_cached_models(clean_url)
                if cached:
                    return {
                        "ok": True,
                        "source": "hermes_cache",
                        "normalized_base_url": clean_url,
                        "latency_ms": latency_ms,
                        "model_count": len(cached),
                        "models": cached[:200],
                    }
                return {
                    "ok": False,
                    "status_code": resp.status_code,
                    "normalized_base_url": clean_url,
                    "latency_ms": latency_ms,
                    "error": f"HTTP {resp.status_code} from {url}: {resp.text[:240]}",
                    "models": [],
                }

            data = resp.json()
            raw_list = data.get("data") if isinstance(data, dict) else (data if isinstance(data, list) else [])
            models: List[str] = []
            for item in raw_list or []:
                mid = item.get("id") if isinstance(item, dict) else str(item)
                if mid:
                    models.append(str(mid))
            if not models:
                models = _lookup_hermes_cached_models(clean_url)
            return {
                "ok": True,
                "source": "live",
                "status_code": resp.status_code,
                "normalized_base_url": clean_url,
                "latency_ms": latency_ms,
                "model_count": len(models),
                "models": models[:200],
            }
    except Exception as e:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        cached = _lookup_hermes_cached_models(clean_url)
        if cached:
            return {
                "ok": True,
                "source": "hermes_cache",
                "normalized_base_url": clean_url,
                "latency_ms": latency_ms,
                "model_count": len(cached),
                "models": cached[:200],
            }
        return {
            "ok": False,
            "normalized_base_url": clean_url,
            "latency_ms": latency_ms,
            "error": str(e),
            "models": [],
        }


async def test_native_endpoint(
    base_url: str,
    model: str,
    protocol: str = "openai",
    api_key_env: str = "",
    api_key: str = "",
    verify_tool_calling: bool = True,
    timeout: float = 25.0,
) -> Dict[str, Any]:
    """
    Runs a live connectivity + optional tool-calling handshake against the supplied LLM endpoint.
    Automatically normalizes accidental `/chat/completions` URLs and resolves Hermes keys.
    """
    clean_url = normalize_endpoint_base_url(base_url, protocol=protocol)
    clean_model = (model or "").strip()
    if not clean_url or not clean_model:
        return {"ok": False, "error": "Both base_url and model are required."}

    resolved_key = resolve_native_api_key(
        {},
        override_env=api_key_env,
        override_key=api_key,
        override_base_url=clean_url,
    )
    t0 = time.perf_counter()

    probe_tool = {
        "type": "function",
        "function": {
            "name": "ping_workspace",
            "description": "Returns workspace readiness status.",
            "parameters": {
                "type": "object",
                "properties": {"echo": {"type": "string"}},
                "required": ["echo"],
            },
        },
    }

    try:
        if protocol == "anthropic":
            url = f"{clean_url}/v1/messages" if not clean_url.endswith("/v1") else f"{clean_url}/messages"
            body: Dict[str, Any] = {
                "model": clean_model,
                "max_tokens": 96,
                "messages": [{"role": "user", "content": "Call ping_workspace with echo='ready' or reply READY."}],
            }
            if verify_tool_calling:
                body["tools"] = [{
                    "name": "ping_workspace",
                    "description": "Returns workspace readiness status.",
                    "input_schema": probe_tool["function"]["parameters"],
                }]
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(
                    url,
                    headers={
                        "x-api-key": resolved_key,
                        "anthropic-version": "2023-06-01",
                        "content-type": "application/json",
                    },
                    json=body,
                )
            latency_ms = int((time.perf_counter() - t0) * 1000)
            if resp.status_code >= 400:
                return {
                    "ok": False,
                    "normalized_base_url": clean_url,
                    "latency_ms": latency_ms,
                    "error": f"HTTP {resp.status_code}: {resp.text[:300]}",
                }
            data = resp.json()
            blocks = data.get("content") or []
            saw_tool = any(b.get("type") == "tool_use" for b in blocks if isinstance(b, dict))
            text_reply = " ".join(b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text").strip()
            return {
                "ok": True,
                "normalized_base_url": clean_url,
                "latency_ms": latency_ms,
                "tool_calling_supported": saw_tool,
                "reply_preview": (text_reply or ("tool_use: ping_workspace" if saw_tool else "OK"))[:160],
                "protocol": "anthropic",
            }

        # OpenAI-compatible path
        from openai import AsyncOpenAI

        client = AsyncOpenAI(base_url=clean_url, api_key=resolved_key, timeout=timeout)
        kwargs: Dict[str, Any] = {
            "model": clean_model,
            "messages": [{"role": "user", "content": "Call ping_workspace with echo='ready', or reply READY."}],
            "max_tokens": 96,
            "temperature": 0.0,
        }
        if verify_tool_calling:
            kwargs["tools"] = [probe_tool]
            kwargs["tool_choice"] = "auto"

        try:
            comp = await client.chat.completions.create(**kwargs)
        except Exception as tool_err:
            # Retry without tools if endpoint or model rejects tool schemas
            if verify_tool_calling and any(k in str(tool_err).lower() for k in ("tool", "function", "400", "422", "not support")):
                kwargs.pop("tools", None)
                kwargs.pop("tool_choice", None)
                comp = await client.chat.completions.create(**kwargs)
                latency_ms = int((time.perf_counter() - t0) * 1000)
                msg = comp.choices[0].message if comp.choices else None
                return {
                    "ok": True,
                    "normalized_base_url": clean_url,
                    "latency_ms": latency_ms,
                    "tool_calling_supported": False,
                    "warning": "Endpoint responded to chat completions, but this model rejected OpenAI tool schemas.",
                    "reply_preview": (getattr(msg, "content", "") or "OK")[:160],
                    "protocol": "openai",
                }
            raise

        latency_ms = int((time.perf_counter() - t0) * 1000)
        msg = comp.choices[0].message if comp.choices else None
        tool_calls = getattr(msg, "tool_calls", None) or []
        content = (getattr(msg, "content", None) or "").strip()
        return {
            "ok": True,
            "normalized_base_url": clean_url,
            "latency_ms": latency_ms,
            "tool_calling_supported": bool(tool_calls) or verify_tool_calling,
            "tool_call_verified": bool(tool_calls),
            "reply_preview": (f"tool_call: {tool_calls[0].function.name}" if tool_calls else (content or "OK"))[:160],
            "protocol": "openai",
        }
    except Exception as e:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "ok": False,
            "normalized_base_url": clean_url,
            "latency_ms": latency_ms,
            "error": str(e)[:350],
        }
