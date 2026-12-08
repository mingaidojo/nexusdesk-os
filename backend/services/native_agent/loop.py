"""
NexusDesk Native Endpoint Async ReAct Execution Loop (BL-EVO-45)
================================================================
Drives autonomous tool-calling turns directly against any OpenAI- or Anthropic-compatible
LLM endpoint (OpenRouter, Ollama, vLLM, OpenAI, Anthropic, Groq, NVIDIA NIM, Nexus Gateway).

Plugs seamlessly into `services.cli_executor.run_agent_cli()` when `agent_engine == "native"`,
supporting multi-turn session persistence, 80% context-window auto-compaction, live WebSocket
telemetry, Pro smart cost-tier & failover routing, and operator interruption.
"""

from __future__ import annotations

import asyncio
import json
import os
import random
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

from core.config import broadcast_event
from services.native_agent.spawner import (
    NATIVE_SESSIONS_DIR,
    get_native_agent,
    normalize_endpoint_base_url,
    resolve_native_api_key,
)
from services.native_agent.tools import (
    execute_native_tool,
    get_anthropic_tools_for_agent,
    get_openai_tools_for_agent,
)

# Registry of active native asyncio Tasks for operator interruption (parallel to ACTIVE_AGENT_PROCS)
ACTIVE_NATIVE_TASKS: Dict[str, asyncio.Task] = {}
_NATIVE_SEQ = 0


def cancel_native_tasks(room_or_session_key: str) -> bool:
    """Cancel every active native agent loop task matching room_or_session_key."""
    cancelled = False
    prefix = f"{room_or_session_key}#"
    for reg_key, task in list(ACTIVE_NATIVE_TASKS.items()):
        if reg_key == room_or_session_key or reg_key.startswith(prefix):
            if not task.done():
                task.cancel()
                cancelled = True
    return cancelled


def has_active_native_task(room_or_session_key: str) -> bool:
    prefix = f"{room_or_session_key}#"
    return any(
        (k == room_or_session_key or k.startswith(prefix)) and not t.done()
        for k, t in ACTIVE_NATIVE_TASKS.items()
    )


def _session_file_for(session_name: Optional[str]) -> Optional[Path]:
    if not session_name:
        return None
    if session_name == "__stateless__" or session_name.startswith("__ephemeral_"):
        return None
    safe = re.sub(r"[^a-zA-Z0-9_.\-]", "_", session_name.strip())
    if not safe:
        return None
    NATIVE_SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    return NATIVE_SESSIONS_DIR / f"{safe}.json"


def clear_native_session(agent_id_or_session: str) -> int:
    """Clear persisted native session JSON files matching an agent ID or session name."""
    if not NATIVE_SESSIONS_DIR.exists():
        return 0
    needle = re.sub(r"[^a-zA-Z0-9_.\-]", "_", (agent_id_or_session or "").strip().lower())
    if not needle:
        return 0
    removed = 0
    for fp in NATIVE_SESSIONS_DIR.glob("*.json"):
        if needle in fp.stem.lower():
            try:
                fp.unlink()
                removed += 1
            except Exception:
                pass
    return removed


def _load_session_messages(sf: Optional[Path]) -> List[Dict[str, Any]]:
    if not sf or not sf.exists():
        return []
    try:
        data = json.loads(sf.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return data
    except Exception:
        pass
    return []


def _save_session_messages(sf: Optional[Path], messages: List[Dict[str, Any]]) -> None:
    if not sf:
        return
    try:
        # Persist compact history (cap at last 80 messages to keep disk lean)
        trimmed = messages[-80:]
        tmp = sf.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(trimmed, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, sf)
    except Exception as e:
        print(f"[NATIVE_LOOP] Warning saving session {sf}: {e}")


def _estimate_tokens(messages: List[Dict[str, Any]]) -> int:
    total_chars = 0
    for m in messages:
        c = m.get("content")
        if isinstance(c, str):
            total_chars += len(c)
        elif c is not None:
            total_chars += len(json.dumps(c, ensure_ascii=False))
        if m.get("tool_calls"):
            total_chars += len(json.dumps(m["tool_calls"], ensure_ascii=False))
    return total_chars // 4


def _compact_messages_if_needed(
    messages: List[Dict[str, Any]],
    max_context_tokens: int,
    compaction_threshold: float,
) -> Tuple[List[Dict[str, Any]], bool]:
    """
    When conversation token estimate exceeds `compaction_threshold * max_context_tokens`:
    1. Truncate verbose older tool outputs.
    2. Collapse older turns beyond the most recent 10 messages into a structured compaction note.
    """
    limit_tokens = int(max_context_tokens * compaction_threshold)
    if _estimate_tokens(messages) <= limit_tokens:
        return messages, False

    system_msgs = [m for m in messages if m.get("role") == "system"][:1]
    non_sys = [m for m in messages if m.get("role") != "system"]

    # Stage 1: shrink older tool results (everything except last 6 messages)
    cutoff = max(0, len(non_sys) - 6)
    shrunk: List[Dict[str, Any]] = []
    for i, m in enumerate(non_sys):
        mc = dict(m)
        if i < cutoff and mc.get("role") == "tool" and isinstance(mc.get("content"), str) and len(mc["content"]) > 600:
            mc["content"] = mc["content"][:450] + "\n... [compacted earlier tool output]"
        shrunk.append(mc)

    candidate = system_msgs + shrunk
    if _estimate_tokens(candidate) <= limit_tokens:
        return candidate, True

    # Stage 2: summarize oldest turns into a single system-context bridge message
    keep_tail = shrunk[-10:] if len(shrunk) > 10 else shrunk
    # Never start tail on an orphaned tool message
    while keep_tail and keep_tail[0].get("role") == "tool":
        keep_tail = keep_tail[1:]

    dropped_count = len(shrunk) - len(keep_tail)
    if dropped_count > 0:
        snippets = []
        for dm in shrunk[:dropped_count]:
            if dm.get("role") in ("user", "assistant") and isinstance(dm.get("content"), str) and dm["content"].strip():
                snippets.append(f"- {dm['role']}: {dm['content'].strip()[:160]}")
        bridge = {
            "role": "user",
            "content": (
                f"[Context Auto-Compaction Notice: {dropped_count} earlier messages were compacted to stay within "
                f"{max_context_tokens} token context budget.]\n" + "\n".join(snippets[-8:])
            ),
        }
        return system_msgs + [bridge] + keep_tail, True

    return candidate, True


def _is_retryable_endpoint_error(err_str: str) -> bool:
    low = (err_str or "").lower()
    return any(
        tok in low
        for tok in (
            "429",
            "rate limit",
            "rate_limit",
            "quota",
            "insufficient_quota",
            "502",
            "503",
            "504",
            "overloaded",
            "temporarily unavailable",
            "connection error",
            "timed out",
        )
    )


async def _call_openai_step(
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, Any]],
    tools: List[Dict[str, Any]],
    temperature: float,
    timeout: float,
) -> Tuple[str, List[Dict[str, Any]]]:
    """Execute one chat completion step against an OpenAI-compatible endpoint."""
    from openai import AsyncOpenAI

    client = AsyncOpenAI(base_url=base_url, api_key=api_key, timeout=timeout, max_retries=0)
    kwargs: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
    }
    if tools:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = "auto"

    try:
        comp = await client.chat.completions.create(**kwargs)
    except Exception as e:
        # Graceful fallback if the endpoint rejects tool definitions on a text-only model
        if tools and any(k in str(e).lower() for k in ("does not support tools", "tools are not supported", "function calling is not")):
            kwargs.pop("tools", None)
            kwargs.pop("tool_choice", None)
            comp = await client.chat.completions.create(**kwargs)
        else:
            raise

    if not comp.choices:
        return "", []

    msg = comp.choices[0].message
    content = (getattr(msg, "content", None) or "").strip()
    raw_calls = getattr(msg, "tool_calls", None) or []
    parsed_calls: List[Dict[str, Any]] = []
    for tc in raw_calls:
        fn = getattr(tc, "function", None)
        parsed_calls.append({
            "id": getattr(tc, "id", None) or f"call_{int(time.time() * 1000)}",
            "name": getattr(fn, "name", "") if fn else "",
            "arguments_raw": getattr(fn, "arguments", "{}") if fn else "{}",
        })
    return content, parsed_calls


async def _call_anthropic_step(
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, Any]],
    tools: List[Dict[str, Any]],
    temperature: float,
    timeout: float,
) -> Tuple[str, List[Dict[str, Any]]]:
    """Execute one step against Anthropic's /v1/messages endpoint without requiring the anthropic SDK."""
    clean_url = base_url.rstrip("/")
    url = f"{clean_url}/v1/messages" if not clean_url.endswith("/v1") else f"{clean_url}/messages"

    system_parts: List[str] = []
    anth_msgs: List[Dict[str, Any]] = []
    for m in messages:
        role = m.get("role")
        if role == "system":
            if m.get("content"):
                system_parts.append(str(m["content"]))
            continue
        if role == "assistant":
            blocks: List[Dict[str, Any]] = []
            if m.get("content"):
                blocks.append({"type": "text", "text": str(m["content"])})
            for tc in m.get("tool_calls") or []:
                fn = tc.get("function") or {}
                try:
                    inp = json.loads(fn.get("arguments") or "{}")
                except Exception:
                    inp = {}
                blocks.append({
                    "type": "tool_use",
                    "id": tc.get("id") or "tool_1",
                    "name": fn.get("name") or "",
                    "input": inp,
                })
            if blocks:
                anth_msgs.append({"role": "assistant", "content": blocks})
            continue
        if role == "tool":
            tool_block = {
                "type": "tool_result",
                "tool_use_id": m.get("tool_call_id") or "tool_1",
                "content": str(m.get("content") or ""),
            }
            if anth_msgs and anth_msgs[-1]["role"] == "user" and isinstance(anth_msgs[-1]["content"], list):
                anth_msgs[-1]["content"].append(tool_block)
            else:
                anth_msgs.append({"role": "user", "content": [tool_block]})
            continue
        # user
        text_val = str(m.get("content") or "")
        if anth_msgs and anth_msgs[-1]["role"] == "user" and isinstance(anth_msgs[-1]["content"], str):
            anth_msgs[-1]["content"] += "\n\n" + text_val
        else:
            anth_msgs.append({"role": "user", "content": text_val})

    body: Dict[str, Any] = {
        "model": model,
        "max_tokens": 4096,
        "temperature": temperature,
        "messages": anth_msgs or [{"role": "user", "content": "Hello"}],
    }
    if system_parts:
        body["system"] = "\n\n".join(system_parts)
    if tools:
        body["tools"] = tools

    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(
            url,
            headers={
                "x-api-key": api_key,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            json=body,
        )
    if resp.status_code >= 400:
        raise RuntimeError(f"Anthropic HTTP {resp.status_code}: {resp.text[:350]}")

    data = resp.json()
    text_chunks: List[str] = []
    parsed_calls: List[Dict[str, Any]] = []
    for block in data.get("content") or []:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "text" and block.get("text"):
            text_chunks.append(str(block["text"]))
        elif block.get("type") == "tool_use":
            parsed_calls.append({
                "id": str(block.get("id") or f"call_{int(time.time() * 1000)}"),
                "name": str(block.get("name") or ""),
                "arguments_raw": json.dumps(block.get("input") or {}, ensure_ascii=False),
            })
    return "\n".join(text_chunks).strip(), parsed_calls


def _select_step_candidates(
    agent_cfg: Dict[str, Any],
    override_model: Optional[str],
    step_idx: int,
    last_tools_were_readonly: bool,
) -> List[Tuple[str, str, str]]:
    """
    Build ordered (base_url, api_key, model) candidates for this ReAct step.
    Implements Pro Smart Cost-Tier Router + Auto-Failover fallback chain.
    """
    protocol = str(agent_cfg.get("protocol") or "openai").strip().lower()
    primary_url = normalize_endpoint_base_url(str(agent_cfg.get("base_url") or ""), protocol=protocol)
    primary_key = resolve_native_api_key(agent_cfg, override_base_url=primary_url)
    primary_model = (
        str(override_model).strip()
        if override_model and str(override_model).strip().lower() not in ("default", "none")
        else str(agent_cfg.get("model") or "").strip()
    )

    candidates: List[Tuple[str, str, str]] = []
    sr = agent_cfg.get("smart_router") or {}

    # Pro Smart Router: use fast/cheap model on intermediate read-only exploration follow-up steps
    if sr.get("enabled") and sr.get("fast_model") and step_idx > 0 and last_tools_were_readonly:
        fast_url = str(sr.get("fast_base_url") or primary_url).strip().rstrip("/")
        fast_key = (
            resolve_native_api_key(agent_cfg, override_env=sr.get("fast_api_key_env"))
            if sr.get("fast_api_key_env")
            else primary_key
        )
        candidates.append((fast_url, fast_key, str(sr["fast_model"]).strip()))

    candidates.append((primary_url, primary_key, primary_model))

    # Append Pro failover models
    if sr.get("enabled"):
        for fb_m in sr.get("fallback_models") or []:
            fb_clean = str(fb_m).strip()
            if fb_clean and all(c[2] != fb_clean for c in candidates):
                candidates.append((primary_url, primary_key, fb_clean))

    return candidates


async def run_native_turn(
    *,
    agent_name: str,
    prompt: str,
    workspace_dir: str,
    agent_model: Optional[str] = None,
    session_name: Optional[str] = None,
    extra_env: Optional[Dict[str, str]] = None,
    timeout_seconds: float = 1200.0,
    soft_timeout_seconds: Optional[float] = None,
    room_id: Optional[str] = None,
    agent_cfg: Optional[Dict[str, Any]] = None,
    subagent_depth: int = 0,
) -> Tuple[str, Optional[str]]:
    """
    Run a full autonomous ReAct turn for a native endpoint agent.
    Returns: (reply_text, error_message_if_any) matching `run_agent_cli()`'s exact contract.
    """
    global _NATIVE_SEQ
    cfg = agent_cfg or get_native_agent(agent_name, include_secrets=True)
    if not cfg:
        return "", f"Native agent '{agent_name}' is not registered in backend/data/native_agents.json."

    if not cfg.get("base_url") or not (agent_model or cfg.get("model")):
        return "", f"Native agent '{agent_name}' is missing base_url or model configuration."

    ws = str(workspace_dir or cfg.get("workspace_dir") or "/tmp")
    Path(ws).mkdir(parents=True, exist_ok=True)
    env_map = dict(extra_env or {})

    protocol = str(cfg.get("protocol") or "openai").strip().lower()
    allowed_tools = list(cfg.get("allowed_tools") or [])
    openai_tools = get_openai_tools_for_agent(allowed_tools)
    anthropic_tools = get_anthropic_tools_for_agent(allowed_tools)
    max_steps = max(1, min(100, int(cfg.get("max_steps") or 30)))
    max_ctx = int(cfg.get("max_context_tokens") or 128000)
    compact_thr = float(cfg.get("compaction_threshold") or 0.80)
    temperature = float(cfg.get("temperature") if cfg.get("temperature") is not None else 0.2)

    system_prompt = (
        f"{cfg.get('system_prompt') or ''}\n\n"
        f"Active Workspace Directory: {ws}\n"
        f"Engine: NexusDesk Native ReAct Runtime ({protocol.upper()})\n"
        f"Available Tools: {', '.join(allowed_tools) if allowed_tools else 'none'}\n"
        f"Only call tools when the task requires inspecting files, running commands, or modifying workspace state. "
        f"For pure discussion, debate, brainstorming, or opinion questions, respond directly without calling tools. "
        f"Always verify edits or command outputs before claiming completion."
    ).strip()

    sf = _session_file_for(session_name)
    history = _load_session_messages(sf)
    if not history or history[0].get("role") != "system":
        history = [{"role": "system", "content": system_prompt}] + [m for m in history if m.get("role") != "system"]
    else:
        history[0] = {"role": "system", "content": system_prompt}
    history.append({"role": "user", "content": prompt})

    proc_key = str(room_id or session_name or f"native_{cfg.get('id') or agent_name}").strip()
    _NATIVE_SEQ += 1
    reg_key = f"{proc_key}#{_NATIVE_SEQ}"
    start_ts = time.time()
    effective_soft = soft_timeout_seconds if (soft_timeout_seconds and soft_timeout_seconds < timeout_seconds) else (timeout_seconds * 0.85)

    async def _execute_loop() -> Tuple[str, Optional[str]]:
        nonlocal history
        last_text = ""
        last_tools_were_readonly = False
        readonly_tools = {"read_file", "glob_files", "ripgrep_search", "web_fetch"}

        for step in range(max_steps):
            elapsed = time.time() - start_ts
            if elapsed >= effective_soft:
                _save_session_messages(sf, history)
                if last_text:
                    return last_text, None
                return "", f"{agent_name} [NATIVE] soft-intercepted at {int(elapsed)}s (step {step}/{max_steps}; session progress saved)."

            history, compacted = _compact_messages_if_needed(history, max_ctx, compact_thr)
            if compacted and room_id:
                await broadcast_event("war_room_speaker_activity", {
                    "room_id": room_id,
                    "agent": agent_name,
                    "engine": "native",
                    "activity": "🗜️ Auto-compacted context window",
                    "elapsed_sec": int(elapsed),
                })

            candidates = _select_step_candidates(cfg, agent_model, step, last_tools_were_readonly)
            chosen_model = candidates[0][2]
            if room_id:
                await broadcast_event("war_room_speaker_activity", {
                    "room_id": room_id,
                    "agent": agent_name,
                    "engine": "native",
                    "model": chosen_model,
                    "activity": f"🧠 Native ReAct step {step + 1}/{max_steps} ({chosen_model})",
                    "elapsed_sec": int(elapsed),
                })

            step_content = ""
            tool_calls: List[Dict[str, Any]] = []
            last_err: Optional[str] = None

            # Build attempt sequence: all candidates, plus 1 jittered retry on primary if only 1 candidate
            attempts = list(candidates)
            if len(attempts) == 1:
                attempts.append(attempts[0])

            for idx, (c_url, c_key, c_model) in enumerate(attempts):
                per_call_timeout = max(20.0, min(180.0, timeout_seconds - (time.time() - start_ts)))
                try:
                    if protocol == "anthropic":
                        step_content, tool_calls = await _call_anthropic_step(
                            base_url=c_url,
                            api_key=c_key,
                            model=c_model,
                            messages=history,
                            tools=anthropic_tools,
                            temperature=temperature,
                            timeout=per_call_timeout,
                        )
                    else:
                        step_content, tool_calls = await _call_openai_step(
                            base_url=c_url,
                            api_key=c_key,
                            model=c_model,
                            messages=history,
                            tools=openai_tools,
                            temperature=temperature,
                            timeout=per_call_timeout,
                        )
                    chosen_model = c_model
                    last_err = None
                    break
                except Exception as exc:
                    last_err = str(exc)
                    if not _is_retryable_endpoint_error(last_err):
                        break
                    has_next = idx + 1 < len(attempts)
                    if has_next:
                        next_model = attempts[idx + 1][2]
                        if room_id:
                            note = (
                                f"⏳ {c_model} throttled/timed out — retrying in ~2s..."
                                if next_model == c_model
                                else f"⚠️ {c_model} failed — failing over to {next_model}..."
                            )
                            await broadcast_event("war_room_speaker_activity", {
                                "room_id": room_id,
                                "agent": agent_name,
                                "engine": "native",
                                "model": next_model,
                                "activity": note,
                                "elapsed_sec": int(time.time() - start_ts),
                            })
                        if next_model == c_model:
                            await asyncio.sleep(random.uniform(1.5, 3.5))

            if last_err is not None:
                low_err = last_err.lower()
                if any(k in low_err for k in ("429", "quota", "rate limit", "rate_limit", "credits", "insufficient")):
                    return "", f"TOKEN_EXHAUSTED: {agent_name} [NATIVE] endpoint rate/quota limit: {last_err[:320]}"
                return "", f"{agent_name} [NATIVE] endpoint error ({chosen_model}): {last_err[:360]}"

            if step_content:
                last_text = step_content

            # No tool calls -> final answer reached
            if not tool_calls:
                history.append({"role": "assistant", "content": step_content})
                _save_session_messages(sf, history)
                return step_content or "(No response returned by native endpoint)", None

            # Record assistant message with tool_calls in OpenAI schema
            assistant_msg: Dict[str, Any] = {
                "role": "assistant",
                "content": step_content or None,
                "tool_calls": [
                    {
                        "id": tc["id"],
                        "type": "function",
                        "function": {"name": tc["name"], "arguments": tc["arguments_raw"]},
                    }
                    for tc in tool_calls
                ],
            }
            history.append(assistant_msg)

            # Execute requested tools
            step_tool_names: List[str] = []
            for tc in tool_calls:
                t_name = tc["name"]
                step_tool_names.append(t_name)
                try:
                    t_args = json.loads(tc["arguments_raw"]) if tc["arguments_raw"] else {}
                    if not isinstance(t_args, dict):
                        t_args = {}
                except Exception:
                    t_args = {}

                activity_label = f"⚙️ {t_name}({str(t_args.get('command') or t_args.get('path') or t_args.get('pattern') or t_args.get('name') or '')[:48]})"
                if room_id:
                    await broadcast_event("war_room_speaker_activity", {
                        "room_id": room_id,
                        "agent": agent_name,
                        "engine": "native",
                        "model": chosen_model,
                        "activity": activity_label,
                        "elapsed_sec": int(time.time() - start_ts),
                    })
                await broadcast_event("native_agent_step", {
                    "agent": agent_name,
                    "step": step + 1,
                    "max_steps": max_steps,
                    "tool": t_name,
                    "model": chosen_model,
                    "room_id": room_id,
                })

                t_output = await execute_native_tool(
                    t_name,
                    t_args,
                    workspace_dir=ws,
                    extra_env=env_map,
                    agent_cfg=cfg,
                    room_id=room_id,
                    subagent_depth=subagent_depth,
                    subagent_runner=run_native_turn,
                )
                history.append({
                    "role": "tool",
                    "tool_call_id": tc["id"],
                    "name": t_name,
                    "content": t_output,
                })

            last_tools_were_readonly = bool(step_tool_names) and all(n in readonly_tools for n in step_tool_names)
            _save_session_messages(sf, history)

        # Max steps reached: return best available summary
        _save_session_messages(sf, history)
        if last_text:
            return last_text, None
        return "", f"{agent_name} [NATIVE] reached max ReAct steps ({max_steps}) without a final text response."

    task = asyncio.create_task(_execute_loop())
    ACTIVE_NATIVE_TASKS[reg_key] = task
    try:
        return await asyncio.wait_for(task, timeout=timeout_seconds)
    except asyncio.TimeoutError:
        task.cancel()
        return "", f"{agent_name} [NATIVE] timed out after {int(timeout_seconds)}s."
    except asyncio.CancelledError:
        task.cancel()
        raise
    finally:
        ACTIVE_NATIVE_TASKS.pop(reg_key, None)
