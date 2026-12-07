"""
NexusDesk War Room Sandbox File Browser, Serving & Storage Routes
=================================================================
Part of NexusDesk War Room Router Package (BL-ARCH-32, BL-EVO-12, BL-UI-50, BL-FS-51).

Handles sandbox disk usage stats, deliverable/scratch file browsing, batch metadata
lookup, authenticated file serving, tar.gz archiving, and scratch pruning.
"""

import mimetypes
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, Response

from core.config import broadcast_event, touch_file_atime_preserve_mtime
from routers.fs import validate_and_resolve_path
from schemas.models import (
    WarRoomSandboxArchiveRequest,
    WarRoomSandboxDeleteFileRequest,
    WarRoomSandboxPruneRequest,
)
from services.war_room.tasks import (
    apply_room_sandbox_permissions,
    get_room_sandbox_path,
    get_sandbox_cache_gen,
    get_sandbox_stats,
    invalidate_sandbox_cache,
    save_room_sandbox_settings,
    should_skip_sandbox_dir,
)

router = APIRouter(tags=["war_room"])

_SANDBOX_EXPLORER_HTML = Path(__file__).resolve().parents[3] / "frontend" / "src" / "templates" / "sandbox_explorer.html"


@router.get("/sandbox-explorer", response_class=HTMLResponse)
def sandbox_explorer_page():
    """Serves the dedicated standalone full-page Sandbox Tree Explorer for opening in a new browser tab."""
    if not _SANDBOX_EXPLORER_HTML.exists():
        raise HTTPException(status_code=404, detail="Sandbox explorer template not found")
    return HTMLResponse(
        content=_SANDBOX_EXPLORER_HTML.read_text(encoding="utf-8"),
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@router.get("/api/war-room/sandbox/stats")
def war_room_sandbox_stats(room_id: str = Query("general")):
    """Retrieves disk space usage statistics and quota tracking for a room's sandbox."""
    return get_sandbox_stats(room_id)


_IGNORED_SANDBOX_DIRS = frozenset({
    "node_modules", "__pycache__", ".git", "Cache", "Code Cache",
    "GPUPersistentCache", "Safe Browsing", "ShaderCache",
})


def _safe_sandbox_subdir(base_dir: Path, folder: Optional[str]) -> Path:
    """Safely resolves a relative subfolder path inside `base_dir` without traversal."""
    if not folder:
        return base_dir
    clean = str(folder).strip().replace("\\", "/").strip("/")
    if not clean:
        return base_dir
    candidate = (base_dir / clean).resolve()
    base_resolved = base_dir.resolve()
    if candidate != base_resolved and base_resolved not in candidate.parents:
        raise HTTPException(status_code=400, detail="Invalid sandbox folder path")
    return candidate


def _build_folder_tree_node(
    dir_path: Path,
    base_dir: Path,
    category: str,
    max_children: int = 150,
) -> Dict[str, Any]:
    """Recursively builds a folder tree node with aggregated file counts and byte sizes."""
    rel = "" if dir_path == base_dir else str(dir_path.relative_to(base_dir)).replace("\\", "/")
    name = category if not rel else dir_path.name
    direct_files = 0
    total_files = 0
    total_size = 0
    child_nodes: List[Dict[str, Any]] = []

    try:
        with os.scandir(dir_path) as it:
            for entry in it:
                ename = entry.name
                if ename.startswith("."):
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if should_skip_sandbox_dir(ename):
                            continue
                        child = _build_folder_tree_node(
                            Path(entry.path),
                            base_dir,
                            category,
                            max_children=max_children,
                        )
                        child_nodes.append(child)
                        total_files += child["file_count"]
                        total_size += child["size_bytes"]
                    elif entry.is_file(follow_symlinks=False):
                        st = entry.stat(follow_symlinks=False)
                        direct_files += 1
                        total_files += 1
                        total_size += st.st_size
                except Exception:
                    continue
    except Exception:
        pass

    child_nodes.sort(key=lambda c: (c["size_bytes"], c["file_count"], c["name"].lower()), reverse=True)
    hidden_children = max(0, len(child_nodes) - max_children)
    if hidden_children:
        child_nodes = child_nodes[:max_children]

    return {
        "name": name,
        "category": category,
        "rel_path": rel,
        "abs_path": str(dir_path),
        "direct_files": direct_files,
        "file_count": total_files,
        "size_bytes": total_size,
        "children": child_nodes,
        "hidden_children": hidden_children,
    }


@router.get("/api/war-room/sandbox/tree")
def war_room_sandbox_tree(room_id: str = Query("general")):
    """Returns the hierarchical folder tree for deliverables and scratch with sizes and file counts."""
    rid = (room_id or "general").strip()
    s_path = get_room_sandbox_path(rid)
    roots: List[Dict[str, Any]] = []
    total_files = 0
    total_size = 0
    for cat_name in ("deliverables", "scratch"):
        cat_dir = s_path / cat_name
        if cat_dir.exists() and cat_dir.is_dir():
            node = _build_folder_tree_node(cat_dir, cat_dir, cat_name)
        else:
            node = {
                "name": cat_name,
                "category": cat_name,
                "rel_path": "",
                "abs_path": str(cat_dir),
                "direct_files": 0,
                "file_count": 0,
                "size_bytes": 0,
                "children": [],
                "hidden_children": 0,
            }
        roots.append(node)
        total_files += node["file_count"]
        total_size += node["size_bytes"]
    return {
        "room_id": rid,
        "sandbox_path": str(s_path),
        "total_files": total_files,
        "total_size_bytes": total_size,
        "roots": roots,
    }


_SANDBOX_FILES_TTL_SECONDS = 15.0
_SANDBOX_FILES_CACHE: Dict[Tuple[Any, ...], Tuple[float, Dict[str, Any]]] = {}
_SANDBOX_FILES_LOCKS: Dict[str, threading.Lock] = {}
_SANDBOX_FILES_META_LOCK = threading.Lock()


def _get_files_room_lock(rid: str) -> threading.Lock:
    with _SANDBOX_FILES_META_LOCK:
        lk = _SANDBOX_FILES_LOCKS.get(rid)
        if lk is None:
            lk = threading.Lock()
            _SANDBOX_FILES_LOCKS[rid] = lk
        return lk


@router.get("/api/war-room/sandbox/files")
def war_room_sandbox_files(
    room_id: str = Query("general"),
    category: Optional[str] = Query(None, description="Optional filter: 'deliverables' or 'scratch'"),
    folder: Optional[str] = Query(None, description="Optional subfolder relative path inside category"),
    search: Optional[str] = Query(None, description="Optional filename or relative path search query"),
    sort: str = Query("newest", description="Sort order: 'newest', 'largest', or 'name'"),
    limit: int = Query(500, ge=1, le=2000, description="Max files to return"),
):
    """Lists sandbox deliverables and scratch files with fast os.scandir traversal & single-flight TTL caching."""
    rid = (room_id or "general").strip()
    q = (search or "").strip().lower()
    sort_mode = (sort or "newest").strip().lower()
    cache_gen = get_sandbox_cache_gen(rid)
    cache_key = (rid, category or "", folder or "", q, sort_mode, limit, cache_gen)

    now = time.time()
    cached = _SANDBOX_FILES_CACHE.get(cache_key)
    if cached and (now - cached[0]) < _SANDBOX_FILES_TTL_SECONDS:
        return cached[1]

    with _get_files_room_lock(rid):
        now = time.time()
        cached = _SANDBOX_FILES_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _SANDBOX_FILES_TTL_SECONDS:
            return cached[1]

        s_path = get_room_sandbox_path(rid)
        dirs_to_scan = []
        if category == "deliverables":
            base_d = s_path / "deliverables"
            dirs_to_scan.append(("deliverables", base_d, _safe_sandbox_subdir(base_d, folder)))
        elif category == "scratch":
            base_s = s_path / "scratch"
            dirs_to_scan.append(("scratch", base_s, _safe_sandbox_subdir(base_s, folder)))
        else:
            dirs_to_scan.append(("deliverables", s_path / "deliverables", s_path / "deliverables"))
            dirs_to_scan.append(("scratch", s_path / "scratch", s_path / "scratch"))

        files_list: List[Dict[str, Any]] = []
        total_found = 0

        for cat_name, base_dir, scan_dir in dirs_to_scan:
            if not scan_dir.exists():
                continue
            base_str = str(base_dir)
            stack = [str(scan_dir)]
            while stack:
                cur = stack.pop()
                rel_prefix = "" if cur == base_str else os.path.relpath(cur, base_str)
                try:
                    with os.scandir(cur) as it:
                        for entry in it:
                            name = entry.name
                            try:
                                if entry.is_symlink():
                                    continue
                                if entry.is_dir(follow_symlinks=False):
                                    if not should_skip_sandbox_dir(name):
                                        stack.append(entry.path)
                                elif entry.is_file(follow_symlinks=False):
                                    if name.startswith("."):
                                        continue
                                    rel_path = f"{rel_prefix}/{name}" if rel_prefix else name
                                    if q and q not in name.lower() and q not in rel_path.lower():
                                        continue
                                    total_found += 1
                                    st = entry.stat(follow_symlinks=False)
                                    _, ext = os.path.splitext(name)
                                    files_list.append({
                                        "name": name,
                                        "rel_path": rel_path,
                                        "category": cat_name,
                                        "abs_path": entry.path,
                                        "size": st.st_size,
                                        "mtime": st.st_mtime,
                                        "ext": ext.lower(),
                                    })
                            except OSError:
                                continue
                except OSError:
                    continue

        if sort_mode == "largest":
            files_list.sort(key=lambda x: (x["size"], x["mtime"]), reverse=True)
        elif sort_mode == "name":
            files_list.sort(key=lambda x: x["name"].lower())
        else:
            files_list.sort(key=lambda x: x["mtime"], reverse=True)

        limited = files_list[:limit]
        payload = {
            "room_id": rid,
            "sandbox_path": str(s_path),
            "folder": folder or "",
            "total_files": total_found,
            "returned": len(limited),
            "files": limited,
        }
        # Bound cache size to prevent unbounded growth across filter combinations
        if len(_SANDBOX_FILES_CACHE) > 96:
            _SANDBOX_FILES_CACHE.clear()
        _SANDBOX_FILES_CACHE[cache_key] = (time.time(), payload)
        return payload


@router.get("/api/war-room/sandbox/file-meta")
def war_room_sandbox_file_meta(
    paths: List[str] = Query(..., description="File paths (absolute or relative to room sandbox)"),
    room_id: Optional[str] = Query(None, description="War Room ID"),
):
    """Batch metadata lookup for deliverable cards (missing files return `exists=False`)."""
    out: Dict[str, Any] = {}
    for raw in paths[:50]:
        try:
            target = validate_and_resolve_path(raw, room_id=room_id)
            st = target.stat()
            out[raw] = {
                "exists": True,
                "abs_path": str(target),
                "folder": str(target.parent),
                "size": st.st_size,
                "mtime": st.st_mtime,
            }
        except Exception:
            out[raw] = {"exists": False}
    return {"files": out}


@router.get("/api/war-room/sandbox-file")
def war_room_sandbox_file(
    path: str = Query(..., description="File path (absolute or relative to room sandbox)"),
    room_id: Optional[str] = Query(None, description="War Room ID"),
    download: bool = Query(False, description="Whether to trigger file download"),
    token: Optional[str] = Query(None),
):
    """Serves agent-generated images, PDFs, HTML artifacts, and downloadable files securely."""
    target = validate_and_resolve_path(path, room_id=room_id)
    touch_file_atime_preserve_mtime(target)
    mime_type, _ = mimetypes.guess_type(str(target))
    ext = target.suffix.lower()

    if download:
        return FileResponse(target, media_type=mime_type or "application/octet-stream", filename=target.name)
    if ext in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico"}:
        return FileResponse(target, media_type=mime_type or "image/png")
    if ext == ".pdf":
        return FileResponse(target, media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="{target.name}"'})
    if ext in {".html", ".htm"}:
        with open(target, "r", encoding="utf-8", errors="replace") as f:
            content = f.read(2 * 1024 * 1024)
        return Response(content=content, media_type="text/html; charset=utf-8")

    return FileResponse(target, media_type=mime_type or "application/octet-stream", filename=target.name)


@router.post("/api/war-room/sandbox/archive")
async def war_room_sandbox_archive(req: WarRoomSandboxArchiveRequest):
    """Archives scratch or deliverables into a compressed tarball inside deliverables."""
    rid = req.room_id or "general"
    s_path = get_room_sandbox_path(rid)
    target_dir = s_path / req.target
    if not target_dir.exists():
        raise HTTPException(status_code=404, detail=f"Target directory {req.target} not found")

    ts = time.strftime("%Y%m%d_%H%M%S")
    archive_name = f"sandbox_{rid}_{req.target}_{ts}.tar.gz"
    archive_file = s_path / "deliverables" / archive_name

    proc = subprocess.run(["tar", "-czf", str(archive_file), "-C", str(target_dir), "."], capture_output=True, text=True)
    if proc.returncode != 0:
        raise HTTPException(status_code=500, detail=f"Archive error: {proc.stderr}")

    try:
        os.chmod(archive_file, 0o666)
    except Exception:
        pass

    return {
        "status": "archived",
        "archive_file": str(archive_file),
        "archive_name": archive_name,
        "size_mb": round(archive_file.stat().st_size / (1024 * 1024), 2),
    }


@router.post("/api/war-room/sandbox/prune-scratch")
async def war_room_sandbox_prune_scratch(req: WarRoomSandboxPruneRequest):
    """Prunes temporary scratch files for a room while preserving all deliverables."""
    rid = (req.room_id or "general").strip()
    s_path = get_room_sandbox_path(rid)
    scratch_dir = s_path / "scratch"
    if not scratch_dir.exists():
        return {"status": "ok", "deleted_files": 0, "freed_mb": 0.0, "room_id": rid}

    deleted_count = 0
    freed_bytes = 0
    for root, dirs, files in os.walk(scratch_dir, topdown=False):
        for f in files:
            fp = Path(root) / f
            try:
                sz = fp.stat().st_size
                fp.unlink()
                deleted_count += 1
                freed_bytes += sz
            except Exception as e:
                print(f"[WAR_ROOM_FS] Warning removing scratch file {fp}: {e}")
        for d in dirs:
            try:
                (Path(root) / d).rmdir()
            except Exception:
                pass

    freed_mb = round(freed_bytes / (1024 * 1024), 2)
    invalidate_sandbox_cache(rid)
    stats_now = get_sandbox_stats(rid, force_refresh=True)
    await broadcast_event("war_room_sandbox_updated", {"room_id": rid, "stats": stats_now})
    return {"status": "pruned", "room_id": rid, "deleted_files": deleted_count, "freed_mb": freed_mb, "stats": stats_now}


@router.post("/api/war-room/sandbox/settings")
async def war_room_sandbox_update_settings(req: Request):
    """Updates per-room War Room workspace folder location, quota, scratch TTL, and multi-engine access mode."""
    body = await req.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    rid = str(body.get("room_id") or "general").strip()
    migrate_existing = bool(body.get("migrate_existing", True))
    try:
        res = save_room_sandbox_settings(rid, body, migrate_existing=migrate_existing)
        invalidate_sandbox_cache(rid)
        stats_now = get_sandbox_stats(rid, force_refresh=True)
        await broadcast_event("war_room_sandbox_updated", {"room_id": rid, "stats": stats_now})
        return {"status": "ok", **res, "stats": stats_now}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/api/war-room/sandbox/repair-permissions")
async def war_room_sandbox_repair_permissions(req: Request):
    """Repairs multi-engine Linux permissions (0777 dirs / 0666 files or lock_deliverables) on a room sandbox."""
    try:
        body = await req.json()
    except Exception:
        body = {}
    rid = str(body.get("room_id") or "general").strip()
    rep = apply_room_sandbox_permissions(rid)
    invalidate_sandbox_cache(rid)
    stats_now = get_sandbox_stats(rid, force_refresh=True)
    return {"status": "ok", **rep, "stats": stats_now}


@router.post("/api/war-room/sandbox/delete-file")
async def war_room_sandbox_delete_file(req: WarRoomSandboxDeleteFileRequest):
    """Safely deletes a single regular file inside a room's deliverables/ or scratch/ folder."""
    rid = (req.room_id or "general").strip()
    raw_path = (req.path or "").strip()
    if not raw_path:
        raise HTTPException(status_code=400, detail="File path is required")

    s_path = get_room_sandbox_path(rid)
    s_resolved = s_path.resolve()
    allowed_roots = ((s_resolved / "deliverables").resolve(), (s_resolved / "scratch").resolve())

    candidate_raw = Path(raw_path)
    if not candidate_raw.is_absolute():
        candidate_raw = s_path / raw_path.lstrip("/")

    if candidate_raw.is_symlink():
        raise HTTPException(status_code=400, detail="Refusing to delete symlinks")

    target = candidate_raw.resolve()
    if not any(root in target.parents for root in allowed_roots):
        raise HTTPException(status_code=403, detail="Access denied: file must live inside deliverables/ or scratch/")

    if not target.exists():
        raise HTTPException(status_code=404, detail="File not found")
    if not target.is_file():
        raise HTTPException(status_code=400, detail="Only regular files can be deleted")

    file_size = target.stat().st_size
    try:
        target.unlink()
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=f"Permission denied deleting file: {exc}") from exc

    invalidate_sandbox_cache(rid)
    stats_now = get_sandbox_stats(rid, force_refresh=True)
    await broadcast_event("war_room_sandbox_updated", {"room_id": rid, "stats": stats_now})
    return {
        "status": "deleted",
        "room_id": rid,
        "deleted_path": str(target),
        "name": target.name,
        "freed_bytes": file_size,
        "stats": stats_now,
    }
