"""
NexusDesk Guide / Help Assistant Service
Zero-dependency hybrid KB + keyword section retriever + sanitized read-only diagnostics.
Uses `run_agent_cli(..., session_name="__stateless__")` backed by any user-selectable active agent.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from core.config import (
    APP_VERSION,
    BASE_DIR,
    DATA_DIR,
    get_build_id,
    get_edition_capabilities,
    get_env_value,
    get_instance_user_context,
    is_auth_enabled,
)

HELP_KB_FILE = BASE_DIR / "backend" / "data_static" / "help_kb.json"
HELP_CONFIG_FILE = DATA_DIR / "help_assistant_config.json"


def _detect_edition() -> str:
    try:
        caps = get_edition_capabilities()
        if isinstance(caps, dict):
            ed = str(caps.get("edition") or "").strip().lower()
            if ed in ("oss", "pro"):
                return ed
    except Exception:
        pass
    ed_env = get_env_value("NEXUSDESK_EDITION", "oss").strip().lower()
    return "pro" if ed_env == "pro" else "oss"


def load_help_kb(edition: Optional[str] = None) -> Dict[str, Any]:
    """Load help_kb.json and filter Pro-only content when running in OSS mode."""
    ed = (edition or _detect_edition()).strip().lower()
    if not HELP_KB_FILE.is_file():
        return {
            "version": APP_VERSION,
            "edition": ed,
            "categories": [{"id": "all", "label": "All"}],
            "starter_prompts": [],
            "shortcuts": [],
            "edition_limits": [],
            "tips_and_tricks": [],
            "articles": [],
        }
    raw = json.loads(HELP_KB_FILE.read_text(encoding="utf-8"))

    def _allowed(item: Dict[str, Any]) -> bool:
        item_ed = str(item.get("edition") or "all").strip().lower()
        return ed == "pro" or item_ed != "pro"

    articles = [a for a in raw.get("articles", []) if _allowed(a)]
    tips = [t for t in raw.get("tips_and_tricks", []) if _allowed(t)]
    used_cats = {a.get("category") for a in articles}
    categories = [
        c for c in raw.get("categories", [])
        if c.get("id") == "all" or c.get("id") in used_cats
    ]
    return {
        "version": raw.get("version", APP_VERSION),
        "edition": ed,
        "categories": categories,
        "starter_prompts": raw.get("starter_prompts", []),
        "shortcuts": raw.get("shortcuts", []),
        "edition_limits": raw.get("edition_limits", []),
        "tips_and_tricks": tips,
        "articles": articles,
    }


def _tokenize(text: str) -> List[str]:
    return [t for t in re.findall(r"[a-z0-9_/\-]{2,}", (text or "").lower()) if len(t) >= 2]


def _score_text(tokens: List[str], haystack: str, keywords: Optional[List[str]] = None) -> int:
    if not tokens:
        return 0
    low = (haystack or "").lower()
    kw_set = {str(k).lower() for k in (keywords or [])}
    score = 0
    for tok in set(tokens):
        if tok in kw_set:
            score += 6
        elif any(tok in kw for kw in kw_set):
            score += 3
        if tok in low:
            score += min(low.count(tok), 4)
    return score


def _load_markdown_sections() -> List[Dict[str, str]]:
    """Split README.md and docs/*.md into searchable heading sections."""
    doc_files: List[Path] = []
    readme = BASE_DIR / "README.md"
    if readme.is_file():
        doc_files.append(readme)
    docs_dir = BASE_DIR / "docs"
    if docs_dir.is_dir():
        for md in sorted(docs_dir.glob("*.md")):
            doc_files.append(md)

    sections: List[Dict[str, str]] = []
    for path in doc_files:
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        cur_title = path.name
        buf: List[str] = []
        for line in text.splitlines():
            if line.startswith("## ") or line.startswith("### "):
                if buf:
                    body = "\n".join(buf).strip()
                    if len(body) > 40:
                        sections.append({"source": path.name, "title": cur_title, "text": body[:1200]})
                cur_title = line.lstrip("#").strip()
                buf = []
            else:
                buf.append(line)
        if buf:
            body = "\n".join(buf).strip()
            if len(body) > 40:
                sections.append({"source": path.name, "title": cur_title, "text": body[:1200]})
    return sections


def retrieve_relevant_context(query: str, edition: Optional[str] = None, top_k: int = 4) -> List[Dict[str, Any]]:
    """Rank Help KB articles and Markdown doc sections by keyword match."""
    kb = load_help_kb(edition=edition)
    tokens = _tokenize(query)
    scored: List[Tuple[int, Dict[str, Any]]] = []

    for art in kb["articles"]:
        steps_txt = " ".join(f"{s.get('title','')} {s.get('detail','')}" for s in art.get("steps", []))
        tips_txt = " ".join(art.get("tips", []))
        blob = f"{art.get('title','')} {art.get('summary','')} {art.get('whereToClick','')} {steps_txt} {tips_txt}"
        sc = _score_text(tokens, blob, art.get("keywords", []))
        if sc > 0:
            scored.append((sc + 2, {
                "kind": "article",
                "id": art["id"],
                "title": art["title"],
                "whereToClick": art.get("whereToClick", ""),
                "text": (
                    f"{art.get('summary','')}\n"
                    f"Steps: " + " | ".join(f"{s.get('title','')}: {s.get('detail','')}" for s in art.get("steps", []))
                    + (f"\nTips: {' ; '.join(art.get('tips', []))}" if art.get("tips") else "")
                )[:1400],
            }))

    for sec in _load_markdown_sections():
        sc = _score_text(tokens, f"{sec['title']} {sec['text']}")
        if sc > 0:
            scored.append((sc, {
                "kind": "doc",
                "id": f"doc:{sec['source']}",
                "title": f"{sec['source']} — {sec['title']}",
                "whereToClick": "",
                "text": sec["text"][:1000],
            }))

    scored.sort(key=lambda x: x[0], reverse=True)
    if not scored:
        # Default fallback: top onboarding + War Room overview
        return [
            {
                "kind": "article",
                "id": a["id"],
                "title": a["title"],
                "whereToClick": a.get("whereToClick", ""),
                "text": a.get("summary", ""),
            }
            for a in kb["articles"][:2]
        ]
    return [item for _, item in scored[:top_k]]


def get_selectable_help_agents() -> List[Dict[str, Any]]:
    """Return active CLI + Native agents available to back NexusDesk Guide."""
    try:
        from services.war_room.participants import get_all_conference_participants
        raw = get_all_conference_participants()
    except Exception:
        raw = []
    agents: List[Dict[str, Any]] = []
    for p in raw:
        agents.append({
            "id": p.get("id") or str(p.get("name") or "").lower(),
            "name": p.get("name") or p.get("id") or "Agent",
            "engine": p.get("engine") or "unknown",
            "model": p.get("model") or "default",
            "fleet": p.get("fleet") or "default",
            "user": p.get("user") or "default",
            "workspace_dir": p.get("workspace_dir") or "",
        })
    return agents


def get_help_config() -> Dict[str, Any]:
    default_cfg = {"agent_id": "", "agent_name": "", "include_diagnostics": True}
    if not HELP_CONFIG_FILE.is_file():
        return default_cfg
    try:
        data = json.loads(HELP_CONFIG_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {
                "agent_id": str(data.get("agent_id") or "").strip(),
                "agent_name": str(data.get("agent_name") or "").strip(),
                "include_diagnostics": bool(data.get("include_diagnostics", True)),
            }
    except Exception:
        pass
    return default_cfg


def save_help_config(agent_id: str = "", agent_name: str = "", include_diagnostics: Optional[bool] = None) -> Dict[str, Any]:
    cur = get_help_config()
    if agent_id or agent_name:
        cur["agent_id"] = agent_id.strip()
        cur["agent_name"] = agent_name.strip() or agent_id.strip()
    if include_diagnostics is not None:
        cur["include_diagnostics"] = bool(include_diagnostics)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    HELP_CONFIG_FILE.write_text(json.dumps(cur, indent=2), encoding="utf-8")
    return cur


def get_sanitized_runtime_snapshot() -> Dict[str, Any]:
    """Read-only, zero-secret host snapshot to ground troubleshooting & tailored tips."""
    ed = _detect_edition()
    agents = get_selectable_help_agents()
    engines_present = sorted({a["engine"] for a in agents if a.get("engine")})
    from core.platform_compat import get_os_name, has_systemd, is_linux_multiuser
    shared_dir = get_env_value("NEXUSDESK_SHARED_DIR", "")
    if not shared_dir:
        vps_shared = Path("/home/nexus_shared")
        shared_dir = str(vps_shared if vps_shared.is_dir() and os.access(vps_shared, os.W_OK) else (DATA_DIR / "shared"))
    shared_path = Path(shared_dir)
    shared_writable = shared_path.exists() and os.access(shared_path, os.W_OK)

    wa_enabled = False
    tg_enabled = False
    try:
        from services.gateways.store import load_gateways
        gw = load_gateways()
        wa_enabled = bool((gw.get("whatsapp") or {}).get("enabled"))
        tg_enabled = bool((gw.get("telegram") or {}).get("enabled"))
    except Exception:
        pass

    proxy_enabled = False
    try:
        proxy_file = DATA_DIR / "system_proxy.json"
        if proxy_file.is_file():
            pdata = json.loads(proxy_file.read_text(encoding="utf-8"))
            proxy_enabled = bool(pdata.get("enabled") and (pdata.get("profiles") or []))
    except Exception:
        pass

    return {
        "edition": ed,
        "version": APP_VERSION,
        "build_id": get_build_id(),
        "platform": get_os_name(),
        "multi_user_mode": is_linux_multiuser(),
        "has_systemd": has_systemd(),
        "active_agent_count": len(agents),
        "engines_configured": engines_present,
        "node_installed": bool(shutil.which("node")),
        "npm_installed": bool(shutil.which("npm")),
        "auth_enabled": bool(is_auth_enabled()),
        "shared_dir_writable": shared_writable,
        "whatsapp_gateway_enabled": wa_enabled,
        "telegram_gateway_enabled": tg_enabled,
        "proxy_pool_enabled": proxy_enabled,
        "max_custom_war_rooms": get_env_value("NEXUSDESK_MAX_CUSTOM_WAR_ROOMS", "3" if ed == "oss" else "0"),
        "max_war_room_agents": get_env_value("NEXUSDESK_MAX_WAR_ROOM_AGENTS", "3" if ed == "oss" else "0"),
    }


def _resolve_backing_agent(agent_ref: Optional[str]) -> Optional[Dict[str, Any]]:
    agents = get_selectable_help_agents()
    if not agents:
        return None
    cfg = get_help_config()
    target = (agent_ref or cfg.get("agent_id") or cfg.get("agent_name") or "").strip().lower()
    if target:
        for a in agents:
            if a["id"].lower() == target or a["name"].lower() == target:
                return a
    return agents[0]


async def _call_native_direct(agent: Dict[str, Any], system_prompt: str, question: str) -> Optional[str]:
    """Direct single-shot chat/completions HTTP call for Native Agents (~1-3s, skips ReAct tool loop)."""
    try:
        import urllib.request
        from services.native_agent.spawner import get_native_agent
        full_cfg = get_native_agent(agent["id"], include_secrets=True)
        if not full_cfg:
            return None
        base_url = str(full_cfg.get("base_url") or "").rstrip("/")
        api_key = str(full_cfg.get("api_key") or "").strip()
        model = str(agent.get("model") or full_cfg.get("model") or "").strip()
        if not base_url or not model:
            return None
        endpoint = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
        payload = json.dumps({
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": question},
            ],
            "temperature": 0.2,
            "max_tokens": 700,
        }).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        def _do_post():
            req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=25) as resp:
                return json.loads(resp.read().decode("utf-8", errors="replace"))

        import asyncio
        data = await asyncio.to_thread(_do_post)
        choices = data.get("choices") or []
        if choices:
            content = ((choices[0].get("message") or {}).get("content") or "").strip()
            if content:
                return content
    except Exception:
        return None
    return None


async def ask_help_assistant(
    question: str,
    history: Optional[List[Dict[str, str]]] = None,
    agent_ref: Optional[str] = None,
    include_diagnostics: bool = True,
) -> Dict[str, Any]:
    """Answer a NexusDesk Help question using the user-selected backing agent in stateless mode."""
    t0 = time.time()
    q = (question or "").strip()
    if not q:
        raise ValueError("Question cannot be empty.")

    agent = _resolve_backing_agent(agent_ref)
    if not agent:
        raise RuntimeError(
            "No active agents are configured yet. Deploy a Native Agent or CLI specialist in Intelligence → Agents first."
        )

    ed = _detect_edition()
    kb = load_help_kb(edition=ed)

    # Instant fast-path for simple greetings so "hi" never waits on a CLI subprocess
    q_norm = re.sub(r"[^a-z\s]", "", q.lower()).strip()
    if q_norm in ("hi", "hello", "hey", "halo", "hai", "good morning", "good afternoon", "good evening", "ping"):
        return {
            "reply": (
                f"Hi! I'm **NexusDesk Guide** ({ed.upper()} edition), backed by **@{agent['name']}** (`{agent['engine']}`).\n\n"
                "Ask me anything about:\n"
                "- **Features & how-to** (War Rooms, AgentFloor 3D, Automations, Gateways, Proxy Pool)\n"
                "- **Tips & tricks** tailored to your setup\n"
                "- **OSS vs. Pro limits**\n"
                "- **Troubleshooting** errors (HTTP 500, WhatsApp QR, `manage.sh`)\n\n"
                "💡 Pro Tip: Click any quick-ask button above, or switch the backing agent in the dropdown anytime."
            ),
            "agent_used": agent["name"],
            "engine": agent["engine"],
            "model": agent.get("model") or "default",
            "sources": [],
            "elapsed_ms": int((time.time() - t0) * 1000),
        }

    hits = retrieve_relevant_context(q, edition=ed, top_k=3)
    wants_tips = any(w in q.lower() for w in ("tip", "trick", "idea", "best", "recommend", "most", "improve", "optimize", "setup"))
    tips_block = (
        "\n### TIPS & TRICKS:\n"
        + "\n".join(f"- {t['title']}: {t['detail']}" for t in kb.get("tips_and_tricks", [])[:5])
        + "\n"
    ) if wants_tips else ""

    context_blocks = []
    for h in hits:
        loc = f" (UI: {h['whereToClick']})" if h.get("whereToClick") else ""
        context_blocks.append(f"[{h['title']}{loc}]\n{h['text'][:650]}")

    diag_text = ""
    if include_diagnostics:
        snap = get_sanitized_runtime_snapshot()
        diag_text = "\n### LIVE STATUS (NO SECRETS):\n" + json.dumps(snap) + "\n"

    hist_lines = []
    for msg in (history or [])[-4:]:
        role = "User" if str(msg.get("role")) == "user" else "Guide"
        txt = str(msg.get("content") or "").strip()[:280]
        if txt:
            hist_lines.append(f"{role}: {txt}")
    hist_block = ("\n### RECENT:\n" + "\n".join(hist_lines) + "\n") if hist_lines else ""

    menu_map = (
        "WORKSPACE: War Rooms, AgentFloor, Automations"
        + (", AI Teammates" if ed == "pro" else "")
        + " | INTELLIGENCE: Agents, Models & Routing, Knowledge & Tools"
        + " | SYSTEM: Settings (Profile, Channels & Gateways, Security, Service & Logs, Storage & Proxy Pool"
        + (", Self-Evolving" if ed == "pro" else "")
        + ")"
    )

    system_prompt = (
        "CRITICAL: Answer DIRECTLY in ONE concise turn using ONLY the notes below. "
        "Do NOT call any tools, read files, inspect directories, or run bash commands.\n"
        f"You are **NexusDesk Guide** ({ed.upper()} edition), a read-only help assistant. "
        "Never recommend Pro-only menus in OSS. Keep answers crisp with exact sidebar paths. "
        "Optionally add one short `💡 Pro Tip:` line when genuinely helpful.\n\n"
        f"### MENUS: {menu_map}\n\n"
        "### DOCS:\n" + "\n\n".join(context_blocks) + "\n"
        f"{tips_block}{diag_text}{hist_block}\n"
        f"### QUESTION: {q}\n"
    )

    # Fast-path: Native Agents call chat/completions directly (~1-3s, no ReAct tool loop)
    reply = ""
    err = None
    if agent.get("engine") == "native":
        direct_reply = await _call_native_direct(agent, system_prompt, q)
        if direct_reply:
            reply = direct_reply

    if not reply:
        from services.cli_executor import run_agent_cli
        ctx = get_instance_user_context(agent.get("fleet") if agent.get("fleet") not in ("cli_registry", "native") else None)
        ws_dir = agent.get("workspace_dir") or str(ctx.get("workspace", BASE_DIR))

        reply, err = await run_agent_cli(
            agent_name=agent["name"],
            agent_engine=agent["engine"],
            agent_model=agent.get("model"),
            prompt=system_prompt,
            ctx=ctx,
            workspace_dir=ws_dir,
            session_name="__stateless__",
            timeout_seconds=120.0,
            soft_timeout_seconds=95.0,
            disallowed_tools=["Bash", "Write", "Edit", "Read", "Glob", "Grep", "Task", "WebFetch", "WebSearch"],
        )
    elapsed_ms = int((time.time() - t0) * 1000)
    if err and not (reply or "").strip():
        raise RuntimeError(f"{agent['name']} ({agent['engine']}) failed: {err}")

    return {
        "reply": (reply or "").strip() or "No response returned by the selected agent.",
        "agent_used": agent["name"],
        "engine": agent["engine"],
        "model": agent.get("model") or "default",
        "sources": [
            {"id": h["id"], "title": h["title"], "kind": h["kind"]}
            for h in hits
        ],
        "elapsed_ms": elapsed_ms,
    }
