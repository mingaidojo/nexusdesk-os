"""
NexusDesk War Room 1-Level Branching & Merge Service (BL-WAR-62 Phase 2)
========================================================================
Implements strict 1-level (Parent -> Child) Sub/Branch War Rooms:
  - Compact context seeding (Parent pinned directives + ~500-token summary up to
    the branch message, NOT raw full transcript duplication).
  - Write-isolated branch sandbox with read-only `parent_sandbox` symlink.
  - Merge Preview with deliverables conflict detection and LLM/deterministic
    executive summary generation.
  - Explicit operator-approved Merge Summary -> Parent (copies selected
    deliverables safely, posts merge summary card into parent, marks merged).
"""

import asyncio
import json
import os
import re
import shutil
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from services.war_room.context_engine import (
    _extract_turn_digest,
    build_deterministic_summary,
    is_noisy_moderator_message,
    load_room_context_state,
    save_room_context_state,
)
from services.war_room.execution import append_war_room_message, read_war_room_history
from services.war_room.tasks import (
    get_room_sandbox_path,
    invalidate_sandbox_cache,
    should_skip_sandbox_dir,
)


def _format_size_str(n_bytes: int) -> str:
    if n_bytes >= 1024 * 1024:
        return f"{n_bytes / (1024 * 1024):.1f} MB"
    if n_bytes >= 1024:
        return f"{n_bytes / 1024:.1f} KB"
    return f"{n_bytes} B"


def _slice_messages_up_to(messages: List[Dict[str, Any]], msg_id: Optional[str]) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Returns messages up to and including `msg_id` (or all messages if not found/omitted)."""
    if not msg_id:
        return messages, (messages[-1] if messages else None)
    target = str(msg_id).strip()
    for idx, m in enumerate(messages):
        if str(m.get("id") or "") == target:
            return messages[: idx + 1], m
    return messages, (messages[-1] if messages else None)


def setup_branch_sandbox_link(branch_id: str, parent_room_id: str) -> Dict[str, str]:
    """
    Ensures the branch has its own isolated writable sandbox and creates a
    read-only reference symlink `parent_sandbox -> {parent_sandbox}` inside it.
    """
    branch_path = get_room_sandbox_path(branch_id)
    parent_path = get_room_sandbox_path(parent_room_id)
    link_path = branch_path / "parent_sandbox"

    try:
        if link_path.is_symlink():
            if os.readlink(link_path) != str(parent_path):
                link_path.unlink()
                os.symlink(str(parent_path), str(link_path))
        elif not link_path.exists():
            os.symlink(str(parent_path), str(link_path))
    except Exception as e:
        print(f"[WAR_ROOM_BRANCH] Warning creating parent_sandbox symlink for {branch_id}: {e}")

    return {
        "branch_sandbox": str(branch_path),
        "parent_sandbox_link": str(link_path),
        "parent_sandbox_target": str(parent_path),
    }


def seed_branch_context(
    branch_id: str,
    branch_name: str,
    parent_room: Dict[str, Any],
    branch_from_msg_id: Optional[str] = None,
    branch_topic: str = "",
) -> Dict[str, Any]:
    """
    Seeds a newly created child branch room with:
      1. Parent's pinned directives / WoW rules (inherited into branch `pinned_notes`).
      2. Compact ~500-token summary of parent conversation up to `branch_from_msg_id`.
      3. Read-only reference to parent's sandbox (`parent_sandbox/`).
      4. A clean initial system message inside the child branch showing the seed context.
    """
    parent_id = str(parent_room.get("id") or "general")
    parent_name = str(parent_room.get("name") or parent_id)

    parent_msgs = read_war_room_history(parent_id, limit=0)
    sliced_msgs, anchor_msg = _slice_messages_up_to(parent_msgs, branch_from_msg_id)
    substantive = [m for m in sliced_msgs if not is_noisy_moderator_message(m)]

    parent_ctx = load_room_context_state(parent_id)
    parent_pinned = (parent_ctx.get("pinned_notes") or "").strip()
    parent_compacted = (parent_ctx.get("compacted_summary") or "").strip()

    # Build compact seed (~500 tokens / ~2,200 chars max)
    seed_parts: List[str] = []
    if branch_topic and branch_topic.strip():
        seed_parts.append(f"**Branch Focus:** {branch_topic.strip()}")

    if parent_compacted:
        seed_parts.append("### Inherited Parent Summary\n" + parent_compacted[:1100].strip())
    elif substantive:
        det = build_deterministic_summary(substantive[:-3] if len(substantive) > 4 else substantive)
        if det:
            seed_parts.append(det[:1100].strip())

    # Always include concise digests of the last 3-4 turns leading up to the branch point
    tail_turns = substantive[-4:] if substantive else []
    if tail_turns:
        tail_lines = []
        for m in tail_turns:
            d = _extract_turn_digest(m)
            if d:
                tail_lines.append(d)
        if tail_lines:
            seed_parts.append("### Recent Parent Context at Branch Point\n" + "\n".join(tail_lines))

    anchor_preview = ""
    if anchor_msg:
        a_sender = anchor_msg.get("sender") or "Unknown"
        a_txt = re.sub(r"\s+", " ", (anchor_msg.get("text") or "").strip())[:240]
        anchor_preview = f"@{a_sender}: {a_txt}"

    seed_summary = "\n\n".join(seed_parts).strip()
    if len(seed_summary) > 2200:
        seed_summary = seed_summary[:2150].rstrip() + "\n... *(truncated to compact seed budget)*"

    # Persist into branch context state
    branch_ctx = load_room_context_state(branch_id)
    inherited_notes_lines = [
        f"Sub-Room Branch of `{parent_name}` (`{parent_id}`).",
        "Parent sandbox files are readable at `parent_sandbox/` (READ-ONLY — write all new outputs to this branch's `deliverables/` or `scratch/`).",
    ]
    if parent_pinned:
        inherited_notes_lines.append("\nInherited Parent Directives:\n" + parent_pinned)
    branch_ctx["pinned_notes"] = "\n".join(inherited_notes_lines).strip()
    branch_ctx["compacted_summary"] = seed_summary
    branch_ctx["compaction_mode"] = "branch_seed"
    branch_ctx["total_messages_seen"] = 0
    save_room_context_state(branch_id, branch_ctx)

    # Link sandboxes
    sandbox_info = setup_branch_sandbox_link(branch_id, parent_id)

    # Post opening system context card inside the branch room
    msg_lines = [
        f"🌿 **Branch Sub-Room Created** from **{parent_name}** (`{parent_id}`)",
    ]
    if anchor_preview:
        msg_lines.append(f"> **Branch Point:** {anchor_preview}")
    if seed_summary:
        msg_lines.append(f"\n{seed_summary}")
    msg_lines.append(
        "\n*Isolated branch sandbox active (`deliverables/` & `scratch/`). "
        "Parent deliverables are readable via `parent_sandbox/`. "
        "Use **Merge Summary → Parent** when ready to consolidate results.*"
    )

    seed_msg = {
        "id": str(uuid.uuid4()),
        "room_id": branch_id,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": "\n".join(msg_lines),
        "timestamp": time.time(),
        "branch_meta": {
            "event": "branch_created",
            "parent_room_id": parent_id,
            "parent_room_name": parent_name,
            "branch_from_msg_id": branch_from_msg_id,
        },
    }
    append_war_room_message(seed_msg, room_id=branch_id)

    return {
        "seed_summary": seed_summary,
        "anchor_preview": anchor_preview,
        "sandbox": sandbox_info,
        "seed_message": seed_msg,
    }


def list_branch_deliverables_with_conflicts(branch_id: str, parent_room_id: str) -> List[Dict[str, Any]]:
    """
    Lists all deliverable files inside `{branch_sandbox}/deliverables/` and checks
    whether each relative path already exists inside `{parent_sandbox}/deliverables/`.
    """
    branch_deliv = get_room_sandbox_path(branch_id) / "deliverables"
    parent_deliv = get_room_sandbox_path(parent_room_id) / "deliverables"
    results: List[Dict[str, Any]] = []

    if not branch_deliv.exists():
        return results

    def _walk(cur: Path, depth: int = 0):
        if depth > 4:
            return
        try:
            with os.scandir(cur) as it:
                entries = list(it)
        except Exception:
            return
        for entry in entries:
            if entry.name.startswith("."):
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    if should_skip_sandbox_dir(entry.name):
                        continue
                    _walk(Path(entry.path), depth + 1)
                elif entry.is_file(follow_symlinks=False):
                    fp = Path(entry.path)
                    rel = str(fp.relative_to(branch_deliv)).replace("\\", "/")
                    st = entry.stat(follow_symlinks=False)
                    parent_target = parent_deliv / rel
                    conflict = parent_target.exists() and parent_target.is_file()
                    parent_size = 0
                    if conflict:
                        try:
                            parent_size = parent_target.stat().st_size
                        except Exception:
                            parent_size = 0
                    results.append({
                        "rel_path": rel,
                        "name": fp.name,
                        "size_bytes": st.st_size,
                        "size_str": _format_size_str(st.st_size),
                        "mtime": st.st_mtime,
                        "conflict": conflict,
                        "parent_size_bytes": parent_size,
                        "parent_size_str": _format_size_str(parent_size) if conflict else "",
                    })
            except Exception:
                continue

    _walk(branch_deliv)
    results.sort(key=lambda x: (-x["mtime"], x["rel_path"]))
    return results[:100]


def _generate_merge_summary_llm_sync(
    branch_name: str,
    parent_name: str,
    messages: List[Dict[str, Any]],
    deliverables: List[Dict[str, Any]],
) -> Optional[str]:
    """Calls configured fast dispatcher LLM to draft an executive merge summary."""
    try:
        from services.war_room.orchestration import (
            get_llm_provider_creds,
            load_dispatcher_config,
            resolve_agent_model_creds,
        )

        cfg = load_dispatcher_config()
        creds = None
        model = cfg.get("llm_model", "gemini-2.5-flash")

        if cfg.get("llm_source") == "agent":
            agent_creds = resolve_agent_model_creds(
                cfg.get("llm_agent_name", "Chroma"),
                model_override=cfg.get("llm_model"),
            )
            if agent_creds:
                creds = {"api_key": agent_creds["api_key"], "base_url": agent_creds["base_url"]}
                model = agent_creds["model"]

        if not creds:
            creds = get_llm_provider_creds(cfg.get("llm_provider", "abacus"))

        if not creds or not creds.get("api_key") or not creds.get("base_url"):
            return None

        turn_lines = []
        for m in messages[-25:]:
            sender = m.get("sender") or "Unknown"
            stype = m.get("sender_type", "agent")
            txt = (m.get("text") or "").strip()
            if len(txt) > 800:
                txt = txt[:550] + " ... " + txt[-250:]
            turn_lines.append(f"[{stype.upper()}] {sender}: {txt}")

        deliv_lines = [f"- deliverables/{d['rel_path']} ({d['size_str']})" for d in deliverables[:20]]
        system_prompt = (
            "You are summarizing a completed Sub-Room Branch of a Multi-Agent War Room for merge back into its Parent War Room.\n"
            "Write a crisp, high-signal Executive Summary in Markdown (max 220 words).\n"
            "Include:\n"
            "1. Key Findings / Outcomes (bullet points)\n"
            "2. Decisions Made or Changes Applied\n"
            "3. Recommended Next Steps for the Parent Room (if any)\n"
            "Be concrete, preserve exact filenames/metrics, and avoid fluff."
        )
        user_prompt = (
            f"Parent Room: {parent_name}\n"
            f"Branch Sub-Room: {branch_name}\n"
            f"Branch Deliverables:\n" + ("\n".join(deliv_lines) if deliv_lines else "(None)") + "\n\n"
            f"Branch Conversation:\n" + "\n\n".join(turn_lines)
        )

        url = creds["base_url"].rstrip("/") + "/chat/completions"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.15,
            "max_tokens": 500,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {creds['api_key']}",
                "User-Agent": "NexusDesk-BranchMerge/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            resp_data = json.loads(resp.read().decode("utf-8"))
            content = resp_data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
            if content and len(content) > 40:
                return content
    except Exception as e:
        print(f"[WAR_ROOM_BRANCH] LLM merge summary fallback for {branch_name}: {e}")
    return None


def _build_deterministic_merge_summary(
    branch_name: str,
    substantive_msgs: List[Dict[str, Any]],
    deliverables: List[Dict[str, Any]],
) -> str:
    """Fast deterministic fallback executive summary for merging a branch into its parent."""
    parts = [f"### Executive Summary — `{branch_name}`"]
    if substantive_msgs:
        bullets = []
        for m in substantive_msgs[-10:]:
            d = _extract_turn_digest(m)
            if d:
                bullets.append(d)
        if bullets:
            parts.append("\n".join(bullets[-6:]))
    else:
        parts.append("- Sub-room branch completed with no substantive agent turns yet.")
    if deliverables:
        d_list = ", ".join([f"`{d['rel_path']}`" for d in deliverables[:8]])
        parts.append(f"**Produced Deliverables ({len(deliverables)}):** {d_list}")
    return "\n\n".join(parts)


async def generate_branch_merge_preview(
    branch_room: Dict[str, Any],
    parent_room: Dict[str, Any],
    use_llm: bool = True,
) -> Dict[str, Any]:
    """Generates a Merge Preview payload (deliverables + conflict flags + editable summary)."""
    branch_id = str(branch_room.get("id"))
    parent_id = str(parent_room.get("id"))
    branch_name = str(branch_room.get("name") or branch_id)
    parent_name = str(parent_room.get("name") or parent_id)

    all_msgs = read_war_room_history(branch_id, limit=0)
    substantive = [
        m for m in all_msgs
        if not is_noisy_moderator_message(m)
        and not (isinstance(m.get("branch_meta"), dict) and m["branch_meta"].get("event") == "branch_created")
    ]
    deliverables = list_branch_deliverables_with_conflicts(branch_id, parent_id)
    conflict_count = sum(1 for d in deliverables if d.get("conflict"))

    summary_text = None
    summary_mode = "deterministic"
    if use_llm and substantive:
        summary_text = await asyncio.to_thread(
            _generate_merge_summary_llm_sync,
            branch_name,
            parent_name,
            substantive,
            deliverables,
        )
        if summary_text:
            summary_mode = "llm"

    if not summary_text:
        summary_text = _build_deterministic_merge_summary(branch_name, substantive, deliverables)
        summary_mode = "deterministic"

    return {
        "branch_id": branch_id,
        "branch_name": branch_name,
        "branch_status": branch_room.get("branch_status") or "open",
        "parent_id": parent_id,
        "parent_name": parent_name,
        "message_count": len(substantive),
        "deliverables": deliverables,
        "conflict_count": conflict_count,
        "summary": summary_text,
        "summary_mode": summary_mode,
    }


def _safe_copy_deliverables_to_parent(
    branch_id: str,
    parent_room_id: str,
    selected_rel_paths: List[str],
    overwrite_conflicts: bool = False,
) -> List[Dict[str, Any]]:
    """Safely copies selected branch deliverables into parent's deliverables/ folder."""
    branch_deliv = (get_room_sandbox_path(branch_id) / "deliverables").resolve()
    parent_deliv = (get_room_sandbox_path(parent_room_id) / "deliverables").resolve()
    copied: List[Dict[str, Any]] = []

    for raw_rel in selected_rel_paths:
        clean_rel = str(raw_rel or "").strip().replace("\\", "/").lstrip("/")
        if not clean_rel or ".." in Path(clean_rel).parts:
            continue
        src = (branch_deliv / clean_rel).resolve()
        if branch_deliv not in src.parents or not src.exists() or not src.is_file():
            continue

        dst = (parent_deliv / clean_rel).resolve()
        if parent_deliv not in dst.parents:
            continue

        was_conflict = dst.exists()
        renamed = False
        if was_conflict and not overwrite_conflicts:
            short_tag = re.sub(r"[^a-zA-Z0-9_-]", "", branch_id)[-8:] or "branch"
            candidate_name = f"{dst.stem}_from_{short_tag}{dst.suffix}"
            dst = dst.with_name(candidate_name)
            renamed = True

        dst.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(dst.parent, 0o777)
        except Exception:
            pass

        shutil.copy2(str(src), str(dst))
        try:
            os.chmod(dst, 0o666)
        except Exception:
            pass

        final_rel = str(dst.relative_to(parent_deliv)).replace("\\", "/")
        copied.append({
            "source_rel": clean_rel,
            "dest_rel": final_rel,
            "overwritten": bool(was_conflict and overwrite_conflicts),
            "renamed": renamed,
            "size_str": _format_size_str(dst.stat().st_size),
        })

    if copied:
        invalidate_sandbox_cache(parent_room_id)

    return copied


def execute_branch_merge_to_parent(
    branch_room: Dict[str, Any],
    parent_room: Dict[str, Any],
    summary_text: str,
    selected_deliverables: List[str],
    overwrite_conflicts: bool = False,
) -> Dict[str, Any]:
    """
    Copies approved deliverables to the parent sandbox, posts a clean Merge Summary
    card into the parent room transcript, and returns the created parent message + copy log.
    """
    branch_id = str(branch_room.get("id"))
    parent_id = str(parent_room.get("id"))
    branch_name = str(branch_room.get("name") or branch_id)

    copied_files = _safe_copy_deliverables_to_parent(
        branch_id=branch_id,
        parent_room_id=parent_id,
        selected_rel_paths=selected_deliverables or [],
        overwrite_conflicts=overwrite_conflicts,
    )

    clean_summary = (summary_text or "").strip() or f"Merged sub-room branch **{branch_name}**."

    md_lines = [
        f"🔀 **Merged Sub-Room Branch: `{branch_name}`** (`{branch_id}`)",
        "",
        clean_summary,
    ]
    if copied_files:
        md_lines.append("")
        md_lines.append(f"**Merged Deliverables ({len(copied_files)}):**")
        for cf in copied_files:
            note = ""
            if cf["overwritten"]:
                note = " *(overwrote existing)*"
            elif cf["renamed"]:
                note = f" *(renamed from `{cf['source_rel']}`)*"
            md_lines.append(f"- `deliverables/{cf['dest_rel']}` ({cf['size_str']}){note}")

    merge_msg = {
        "id": str(uuid.uuid4()),
        "room_id": parent_id,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": "\n".join(md_lines),
        "timestamp": time.time(),
        "branch_meta": {
            "event": "branch_merged",
            "branch_id": branch_id,
            "branch_name": branch_name,
            "copied_files": copied_files,
        },
    }
    append_war_room_message(merge_msg, room_id=parent_id)

    # Also log merge confirmation inside the branch room
    branch_note = {
        "id": str(uuid.uuid4()),
        "room_id": branch_id,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": (
            f"✅ **Merged into Parent (`{parent_room.get('name') or parent_id}`)** — "
            f"Summary posted (`{merge_msg['id'][:8]}`) with {len(copied_files)} deliverable(s) copied."
        ),
        "timestamp": time.time(),
        "branch_meta": {
            "event": "branch_merged_ack",
            "parent_room_id": parent_id,
            "merged_summary_msg_id": merge_msg["id"],
        },
    }
    append_war_room_message(branch_note, room_id=branch_id)

    return {
        "parent_message": merge_msg,
        "branch_message": branch_note,
        "copied_files": copied_files,
    }
