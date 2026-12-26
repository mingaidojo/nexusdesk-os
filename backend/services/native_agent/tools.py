"""
NexusDesk Native Agent Toolset & Sandboxed Executors (BL-EVO-45)
================================================================
Provides OpenAI-compatible function-calling schemas and async local executors for
autonomous coding, file editing, search, web retrieval, and (Pro) dynamic sub-agent spawning.
"""

from __future__ import annotations

import asyncio
import glob as globlib
import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Coroutine, Dict, List, Optional

import httpx

MAX_TOOL_OUTPUT_CHARS = 18000

# In-memory ledger of active & recent ephemeral sub-agents spawned by Lead Orchestrators (Pro)
EPHEMERAL_SUBAGENTS: List[Dict[str, Any]] = []
_MAX_SUBAGENT_HISTORY = 40


def get_ephemeral_subagents(limit: int = 20) -> List[Dict[str, Any]]:
    return list(reversed(EPHEMERAL_SUBAGENTS[-limit:]))


def _record_subagent(entry: Dict[str, Any]) -> None:
    EPHEMERAL_SUBAGENTS.append(entry)
    if len(EPHEMERAL_SUBAGENTS) > _MAX_SUBAGENT_HISTORY:
        del EPHEMERAL_SUBAGENTS[: len(EPHEMERAL_SUBAGENTS) - _MAX_SUBAGENT_HISTORY]


def _truncate(text: str, limit: int = MAX_TOOL_OUTPUT_CHARS) -> str:
    if not text:
        return ""
    if len(text) <= limit:
        return text
    head = text[: int(limit * 0.7)]
    tail = text[-int(limit * 0.25) :]
    omitted = len(text) - len(head) - len(tail)
    return f"{head}\n\n... [{omitted} chars truncated] ...\n\n{tail}"


def _resolve_path(raw_path: str, workspace_dir: str) -> Path:
    p = Path((raw_path or ".").strip())
    if not p.is_absolute():
        p = Path(workspace_dir) / p
    return p.resolve()


TOOL_SCHEMAS: Dict[str, Dict[str, Any]] = {
    "run_bash": {
        "type": "function",
        "function": {
            "name": "run_bash",
            "description": "Execute a shell command in the agent workspace or sandbox directory and return exit code, stdout, and stderr.",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "Bash command to run."},
                    "timeout": {"type": "integer", "description": "Timeout in seconds (default 60, max 300)."},
                },
                "required": ["command"],
            },
        },
    },
    "read_file": {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a text file with line numbers. Use start_line and end_line for large files.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute or workspace-relative file path."},
                    "start_line": {"type": "integer", "description": "1-based start line (default 1)."},
                    "end_line": {"type": "integer", "description": "1-based end line inclusive (default 250)."},
                },
                "required": ["path"],
            },
        },
    },
    "write_file": {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Create or overwrite a file with the given UTF-8 content, creating parent directories automatically.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute or workspace-relative file path."},
                    "content": {"type": "string", "description": "Full file content to write."},
                },
                "required": ["path", "content"],
            },
        },
    },
    "edit_file": {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "Surgical search-and-replace inside an existing file. Replaces exact old_text with new_text.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute or workspace-relative file path."},
                    "old_text": {"type": "string", "description": "Exact existing text block to replace."},
                    "new_text": {"type": "string", "description": "Replacement text block."},
                    "replace_all": {"type": "boolean", "description": "Replace all occurrences (default false)."},
                },
                "required": ["path", "old_text", "new_text"],
            },
        },
    },
    "glob_files": {
        "type": "function",
        "function": {
            "name": "glob_files",
            "description": "Find files matching a glob pattern (e.g. '**/*.py' or 'src/*.js') relative to workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Glob pattern."},
                    "max_results": {"type": "integer", "description": "Max files to return (default 100)."},
                },
                "required": ["pattern"],
            },
        },
    },
    "ripgrep_search": {
        "type": "function",
        "function": {
            "name": "ripgrep_search",
            "description": "Fast regex search across workspace files using ripgrep.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Regex or literal search pattern."},
                    "path": {"type": "string", "description": "Subdirectory or file path (default '.')."},
                    "max_results": {"type": "integer", "description": "Maximum matching lines (default 60)."},
                },
                "required": ["pattern"],
            },
        },
    },
    "web_fetch": {
        "type": "function",
        "function": {
            "name": "web_fetch",
            "description": "Fetch content from an HTTP/HTTPS URL and return cleaned text or JSON.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "Target HTTP/HTTPS URL."},
                    "max_chars": {"type": "integer", "description": "Max characters to return (default 10000)."},
                },
                "required": ["url"],
            },
        },
    },
    "spawn_subagent": {
        "type": "function",
        "function": {
            "name": "spawn_subagent",
            "description": "[PRO] Spawn an ephemeral specialist worker agent on a configured LLM endpoint to execute a scoped sub-task and return its verified deliverable.",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Short worker name (e.g. Worker-SQL-Audit)."},
                    "role": {"type": "string", "description": "Specialist role for the worker."},
                    "task": {"type": "string", "description": "Detailed scoped task prompt for the worker."},
                    "model": {"type": "string", "description": "Optional override model ID (defaults to smart fast model or parent model)."},
                    "base_url": {"type": "string", "description": "Optional override endpoint URL."},
                },
                "required": ["name", "role", "task"],
            },
        },
    },
}


def get_openai_tools_for_agent(allowed_tools: Optional[List[str]]) -> List[Dict[str, Any]]:
    names = allowed_tools or ["run_bash", "edit_file", "read_file", "write_file", "glob_files", "ripgrep_search", "web_fetch"]
    return [TOOL_SCHEMAS[n] for n in names if n in TOOL_SCHEMAS]


def get_anthropic_tools_for_agent(allowed_tools: Optional[List[str]]) -> List[Dict[str, Any]]:
    out = []
    for item in get_openai_tools_for_agent(allowed_tools):
        fn = item["function"]
        out.append({
            "name": fn["name"],
            "description": fn["description"],
            "input_schema": fn["parameters"],
        })
    return out


async def _exec_run_bash(
    args: Dict[str, Any],
    workspace_dir: str,
    extra_env: Dict[str, str],
    sandbox_mode: str = "host_sandbox",
    docker_image: str = "python:3.11-slim",
) -> str:
    cmd_str = str(args.get("command") or "").strip()
    if not cmd_str:
        return "ERROR: command cannot be empty."
    timeout = max(5, min(300, int(args.get("timeout") or 60)))

    env = os.environ.copy()
    env.update({k: str(v) for k, v in (extra_env or {}).items()})
    env["PYTHONUNBUFFERED"] = "1"

    from core.platform_compat import IS_WINDOWS, subprocess_new_group_kwargs, terminate_process_tree

    if sandbox_mode == "docker" and shutil.which("docker"):
        docker_cmd = [
            "docker", "run", "--rm",
            "-v", f"{workspace_dir}:/workspace",
            "-w", "/workspace",
            "--memory=1g",
            "--cpus=2",
        ]
        for k, v in (extra_env or {}).items():
            docker_cmd.extend(["-e", f"{k}={v}"])
        docker_cmd.extend([docker_image, "bash", "-c", cmd_str])
        proc = await asyncio.create_subprocess_exec(
            *docker_cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            **subprocess_new_group_kwargs(),
        )
    else:
        shell_cmd = cmd_str if IS_WINDOWS else f"umask 000 && {cmd_str}"
        proc = await asyncio.create_subprocess_shell(
            shell_cmd,
            cwd=workspace_dir,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            **subprocess_new_group_kwargs(),
        )

    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        terminate_process_tree(proc, force=True)
        return f"ERROR: Command timed out after {timeout}s: {cmd_str[:160]}"

    out = stdout_b.decode("utf-8", errors="replace").strip()
    err = stderr_b.decode("utf-8", errors="replace").strip()
    parts = [f"exit_code: {proc.returncode}"]
    if out:
        parts.append(f"stdout:\n{out}")
    if err:
        parts.append(f"stderr:\n{err}")
    return _truncate("\n".join(parts))


def _exec_read_file(args: Dict[str, Any], workspace_dir: str) -> str:
    target = _resolve_path(str(args.get("path") or ""), workspace_dir)
    if not target.exists():
        return f"ERROR: File not found: {target}"
    if target.is_dir():
        entries = sorted(p.name + ("/" if p.is_dir() else "") for p in target.iterdir())
        return f"Directory {target} ({len(entries)} entries):\n" + "\n".join(entries[:200])
    start = max(1, int(args.get("start_line") or 1))
    end = max(start, int(args.get("end_line") or (start + 249)))
    lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(lines)
    slice_lines = lines[start - 1 : end]
    numbered = "\n".join(f"{start + i}: {ln}" for i, ln in enumerate(slice_lines))
    return _truncate(f"File: {target} (lines {start}-{min(end, total)} of {total})\n{numbered}")


def _exec_write_file(args: Dict[str, Any], workspace_dir: str) -> str:
    target = _resolve_path(str(args.get("path") or ""), workspace_dir)
    content = str(args.get("content") if args.get("content") is not None else "")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    try:
        os.chmod(str(target), 0o666)
    except Exception:
        pass
    return f"OK: Wrote {len(content)} bytes ({len(content.splitlines())} lines) to {target}"


def _exec_edit_file(args: Dict[str, Any], workspace_dir: str) -> str:
    target = _resolve_path(str(args.get("path") or ""), workspace_dir)
    if not target.exists() or not target.is_file():
        return f"ERROR: File not found: {target}"
    old_text = str(args.get("old_text") or "")
    new_text = str(args.get("new_text") if args.get("new_text") is not None else "")
    replace_all = bool(args.get("replace_all", False))
    if not old_text:
        return "ERROR: old_text must be non-empty."
    content = target.read_text(encoding="utf-8", errors="replace")
    count = content.count(old_text)
    if count == 0:
        return f"ERROR: old_text not found in {target}. Re-read the file with read_file to match exact whitespace."
    if count > 1 and not replace_all:
        return f"ERROR: old_text matched {count} times in {target}. Provide more surrounding context or set replace_all=true."
    updated = content.replace(old_text, new_text) if replace_all else content.replace(old_text, new_text, 1)
    target.write_text(updated, encoding="utf-8")
    return f"OK: Replaced {count if replace_all else 1} occurrence(s) in {target}."


def _exec_glob_files(args: Dict[str, Any], workspace_dir: str) -> str:
    pattern = str(args.get("pattern") or "**/*").strip()
    max_results = max(1, min(300, int(args.get("max_results") or 100)))
    base = Path(workspace_dir)
    matches = sorted(globlib.glob(str(base / pattern), recursive=True))
    rel = []
    for m in matches[:max_results]:
        try:
            rel.append(str(Path(m).relative_to(base)))
        except Exception:
            rel.append(m)
    if not rel:
        return f"No files matched '{pattern}' under {workspace_dir}"
    return f"Found {len(matches)} match(es) (showing {len(rel)}):\n" + "\n".join(rel)


async def _exec_ripgrep_search(args: Dict[str, Any], workspace_dir: str) -> str:
    pattern = str(args.get("pattern") or "").strip()
    if not pattern:
        return "ERROR: pattern is required."
    sub = _resolve_path(str(args.get("path") or "."), workspace_dir)
    max_results = max(1, min(150, int(args.get("max_results") or 60)))

    rg_bin = shutil.which("rg")
    if rg_bin:
        proc = await asyncio.create_subprocess_exec(
            rg_bin, "-n", "--no-heading", "--max-count", str(max_results), pattern, str(sub),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=20)
        out = stdout_b.decode("utf-8", errors="replace").strip()
        if not out:
            err = stderr_b.decode("utf-8", errors="replace").strip()
            return f"No matches found for '{pattern}'." + (f" ({err})" if err else "")
        lines = out.splitlines()[:max_results]
        return _truncate("\n".join(lines))

    # Fallback pure-Python regex search
    rx = re.compile(pattern, re.IGNORECASE)
    hits: List[str] = []
    files_iter = [sub] if sub.is_file() else list(sub.rglob("*"))
    for fp in files_iter:
        if not fp.is_file() or fp.stat().st_size > 2_000_000:
            continue
        try:
            for idx, ln in enumerate(fp.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
                if rx.search(ln):
                    hits.append(f"{fp}:{idx}:{ln[:200]}")
                    if len(hits) >= max_results:
                        return _truncate("\n".join(hits))
        except Exception:
            continue
    return _truncate("\n".join(hits)) if hits else f"No matches found for '{pattern}'."


async def _exec_web_fetch(args: Dict[str, Any]) -> str:
    url = str(args.get("url") or "").strip()
    if not url.startswith(("http://", "https://")):
        return "ERROR: url must start with http:// or https://"
    max_chars = max(500, min(MAX_TOOL_OUTPUT_CHARS, int(args.get("max_chars") or 10000)))
    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
            resp = await client.get(url, headers={"User-Agent": "NexusDesk-NativeAgent/2.1"})
        text = resp.text
        if "html" in (resp.headers.get("content-type") or "").lower():
            text = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.I)
            text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.I)
            text = re.sub(r"<[^>]+>", " ", text)
            text = re.sub(r"\s+", " ", text).strip()
        return _truncate(f"HTTP {resp.status_code} ({url}):\n{text}", limit=max_chars)
    except Exception as e:
        return f"ERROR fetching {url}: {e}"


async def execute_native_tool(
    tool_name: str,
    arguments: Dict[str, Any],
    *,
    workspace_dir: str,
    extra_env: Dict[str, str],
    agent_cfg: Dict[str, Any],
    room_id: Optional[str] = None,
    subagent_depth: int = 0,
    subagent_runner: Optional[Callable[..., Coroutine[Any, Any, Any]]] = None,
) -> str:
    """Dispatch a single tool call requested by the native LLM endpoint."""
    allowed = set(agent_cfg.get("allowed_tools") or [])
    if allowed and tool_name not in allowed:
        return f"ERROR: Tool '{tool_name}' is not enabled for agent '{agent_cfg.get('name', 'native')}'."

    try:
        if tool_name == "run_bash":
            return await _exec_run_bash(
                arguments,
                workspace_dir=workspace_dir,
                extra_env=extra_env,
                sandbox_mode=str(agent_cfg.get("sandbox_mode") or "host_sandbox"),
                docker_image=str(agent_cfg.get("docker_image") or "python:3.11-slim"),
            )
        if tool_name == "read_file":
            return _exec_read_file(arguments, workspace_dir)
        if tool_name == "write_file":
            return _exec_write_file(arguments, workspace_dir)
        if tool_name == "edit_file":
            return _exec_edit_file(arguments, workspace_dir)
        if tool_name == "glob_files":
            return _exec_glob_files(arguments, workspace_dir)
        if tool_name == "ripgrep_search":
            return await _exec_ripgrep_search(arguments, workspace_dir)
        if tool_name == "web_fetch":
            return await _exec_web_fetch(arguments)
        if tool_name == "spawn_subagent":
            if not agent_cfg.get("allow_subagents"):
                return "ERROR: spawn_subagent requires NexusDesk Pro and allow_subagents=true."
            if subagent_depth >= 2:
                return "ERROR: Maximum sub-agent nesting depth (2) reached."
            if not subagent_runner:
                return "ERROR: Sub-agent runner callback unavailable."

            worker_id = f"sub_{uuid.uuid4().hex[:8]}"
            worker_name = str(arguments.get("name") or f"Worker-{worker_id[-4:]}").strip()
            worker_role = str(arguments.get("role") or "Ephemeral Specialist Worker").strip()
            worker_task = str(arguments.get("task") or "").strip()
            if not worker_task:
                return "ERROR: task is required for spawn_subagent."

            sr = agent_cfg.get("smart_router") or {}
            worker_model = str(arguments.get("model") or sr.get("fast_model") or agent_cfg.get("model") or "").strip()
            worker_base_url = str(arguments.get("base_url") or sr.get("fast_base_url") or agent_cfg.get("base_url") or "").strip()

            sub_record = {
                "id": worker_id,
                "parent_agent": agent_cfg.get("name"),
                "name": worker_name,
                "role": worker_role,
                "model": worker_model,
                "base_url": worker_base_url,
                "room_id": room_id,
                "status": "running",
                "started_at": time.time(),
                "finished_at": None,
                "summary": "",
            }
            _record_subagent(sub_record)

            from core.config import broadcast_event
            await broadcast_event("native_subagent_spawned", dict(sub_record))

            worker_cfg = {
                **agent_cfg,
                "id": worker_id,
                "name": worker_name,
                "role": worker_role,
                "model": worker_model,
                "base_url": worker_base_url,
                "allow_subagents": False,
                "allowed_tools": [t for t in (agent_cfg.get("allowed_tools") or []) if t != "spawn_subagent"],
                "max_steps": min(15, int(agent_cfg.get("max_steps") or 15)),
            }

            reply, err = await subagent_runner(
                agent_cfg=worker_cfg,
                prompt=f"You are ephemeral worker {worker_name} ({worker_role}), spawned by {agent_cfg.get('name')}.\nExecute this scoped task and return a concise verified report:\n\n{worker_task}",
                workspace_dir=workspace_dir,
                session_name=f"__ephemeral_{worker_id}__",
                extra_env=extra_env,
                room_id=room_id,
                timeout_seconds=300.0,
                subagent_depth=subagent_depth + 1,
            )

            sub_record["finished_at"] = time.time()
            sub_record["status"] = "error" if err else "completed"
            sub_record["summary"] = (err or reply or "")[:400]
            await broadcast_event("native_subagent_completed", dict(sub_record))

            if err:
                return f"[Sub-Agent {worker_name} ERROR]: {err}"
            return _truncate(f"[Sub-Agent {worker_name} ({worker_model}) COMPLETED]:\n{reply}")

        return f"ERROR: Unknown tool '{tool_name}'."
    except Exception as e:
        return f"ERROR executing {tool_name}: {type(e).__name__}: {e}"
