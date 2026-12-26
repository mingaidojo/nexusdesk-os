import os
import yaml
import psutil
import subprocess
import asyncio
from pathlib import Path
from typing import Optional, List
from fastapi import APIRouter, Request, Query, HTTPException
from pydantic import BaseModel
from core.config import (
    APP_VERSION,
    ARCHIVES_DIR,
    ENV_FILE,
    NEXUSDESK_HOST,
    NEXUSDESK_HOSTS,
    NEXUSDESK_PORT,
    SANDBOXES_DIR,
    SHARED_ROOT,
    get_app_version,
    get_build_id,
    discover_instances,
    get_default_instance_key,
    get_instance_user_context,
    detect_user_engines,
    resolve_fleet_primary_engine,
    get_engine_active_model,
    get_specialist_overrides,
    broadcast_event
)

from core.platform_compat import (
    get_disk_usage_path,
    get_os_name,
    has_systemd,
    is_linux_multiuser,
    schedule_self_restart,
)

router = APIRouter(tags=["fleet"])

@router.get("/api/version")
async def get_version_info():
    """Return canonical NexusDesk semantic version and frontend build ID."""
    return {
        "name": "NexusDesk",
        "version": get_app_version(),
        "build": get_build_id(),
    }

@router.get("/api/system")
async def get_system_health():
    vm = psutil.virtual_memory()
    disk = psutil.disk_usage(get_disk_usage_path(SHARED_ROOT))
    return {
        "version": get_app_version(),
        "build": get_build_id(),
        "platform": get_os_name(),
        "multi_user_mode": is_linux_multiuser(),
        "cpu_percent": psutil.cpu_percent(interval=None),
        "ram_used_mb": round(vm.used / (1024 * 1024), 1),
        "ram_total_mb": round(vm.total / (1024 * 1024), 1),
        "ram_percent": vm.percent,
        "disk_percent": disk.percent,
        "disk_free_gb": round(disk.free / (1024 * 1024 * 1024), 1),
    }

def _detect_network_interfaces() -> List[dict]:
    """Detect available IPv4 interfaces on this host for the Network checklist."""
    import socket
    items = [{"ip": "127.0.0.1", "iface": "lo", "label": "Localhost (Always Enabled)", "locked": True}]
    seen = {"127.0.0.1"}
    try:
        for iface, addrs in psutil.net_if_addrs().items():
            if iface.startswith(("docker", "br-", "veth")):
                continue
            for addr in addrs:
                if addr.family == socket.AF_INET and addr.address and addr.address not in seen:
                    seen.add(addr.address)
                    label = iface
                    if "tailscale" in iface.lower():
                        label = f"Tailscale ({iface})"
                    elif iface.startswith("tun"):
                        label = f"OpenVPN ({iface})"
                    elif iface in ("eth0", "ens3", "enp1s0", "wlan0"):
                        label = f"Primary ({iface})"
                    items.append({"ip": addr.address, "iface": iface, "label": label, "locked": False})
    except Exception:
        pass
    items.append({"ip": "0.0.0.0", "iface": "all", "label": "All Interfaces / LAN (0.0.0.0)", "locked": False})
    return items


@router.get("/api/system/daemon/status")
def get_daemon_status():
    """Retrieve live systemd daemon status for nexusdesk (or container/foreground status)."""
    if Path("/.dockerenv").exists() or os.environ.get("CODESPACES") == "true":
        return {
            "service": "nexusdesk (container)",
            "active": True,
            "status": "active (container)",
            "pid": str(os.getpid()),
            "started_at": None,
            "memory_mb": None,
            "host": NEXUSDESK_HOST,
            "hosts": NEXUSDESK_HOSTS,
            "port": NEXUSDESK_PORT,
            "available_interfaces": _detect_network_interfaces(),
        }
    if not has_systemd():
        import datetime
        p = psutil.Process(os.getpid())
        mem_mb = round(p.memory_info().rss / (1024 * 1024), 1)
        started_str = datetime.datetime.fromtimestamp(p.create_time()).strftime("%Y-%m-%d %H:%M:%S")
        return {
            "service": f"nexusdesk ({get_os_name()})",
            "active": True,
            "status": "running",
            "pid": str(os.getpid()),
            "started_at": started_str,
            "memory_mb": mem_mb,
            "host": NEXUSDESK_HOST,
            "hosts": NEXUSDESK_HOSTS,
            "port": NEXUSDESK_PORT,
            "available_interfaces": _detect_network_interfaces(),
        }
    try:
        proc = subprocess.run(
            ["systemctl", "is-active", "nexusdesk"],
            capture_output=True,
            text=True,
            timeout=5
        )
        is_active = (proc.stdout.strip() == "active")
        if not is_active:
            import datetime
            p = psutil.Process(os.getpid())
            mem_mb = round(p.memory_info().rss / (1024 * 1024), 1)
            started_str = datetime.datetime.fromtimestamp(p.create_time()).strftime("%Y-%m-%d %H:%M:%S")
            return {
                "service": "nexusdesk (foreground)",
                "active": True,
                "status": "running",
                "pid": str(os.getpid()),
                "started_at": started_str,
                "memory_mb": mem_mb,
                "host": NEXUSDESK_HOST,
                "hosts": NEXUSDESK_HOSTS,
                "port": NEXUSDESK_PORT,
                "available_interfaces": _detect_network_interfaces(),
            }

        # Get uptime / start info
        show_proc = subprocess.run(
            ["systemctl", "show", "nexusdesk", "--property=ActiveEnterTimestamp,MainPID,MemoryCurrent"],
            capture_output=True,
            text=True,
            timeout=5
        )
        props = {}
        for line in show_proc.stdout.splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                props[k.strip()] = v.strip()
        
        mem_bytes = int(props.get("MemoryCurrent", 0)) if props.get("MemoryCurrent", "").isdigit() else 0
        mem_mb = round(mem_bytes / (1024 * 1024), 1) if mem_bytes > 0 else None

        return {
            "service": "nexusdesk.service",
            "active": is_active,
            "status": proc.stdout.strip() or "unknown",
            "pid": props.get("MainPID"),
            "started_at": props.get("ActiveEnterTimestamp"),
            "memory_mb": mem_mb,
            "host": NEXUSDESK_HOST,
            "hosts": NEXUSDESK_HOSTS,
            "port": NEXUSDESK_PORT,
            "available_interfaces": _detect_network_interfaces(),
        }
    except Exception as e:
        return {
            "service": "nexusdesk.service",
            "active": True,
            "status": "running",
            "host": NEXUSDESK_HOST,
            "hosts": NEXUSDESK_HOSTS,
            "port": NEXUSDESK_PORT,
            "available_interfaces": _detect_network_interfaces(),
            "error": str(e)
        }


class DaemonNetworkUpdate(BaseModel):
    port: int
    host: Optional[str] = None
    hosts: Optional[List[str]] = None


def _upsert_env_keys(updates: dict) -> None:
    """Safely update or append KEY=VALUE pairs in ENV_FILE without dropping comments."""
    lines = []
    if ENV_FILE.exists():
        lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    remaining = dict(updates)
    new_lines = []
    for raw in lines:
        stripped = raw.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k = stripped.split("=", 1)[0].strip()
            if k in remaining:
                new_lines.append(f"{k}={remaining.pop(k)}")
                continue
        new_lines.append(raw)
    for k, v in remaining.items():
        new_lines.append(f"{k}={v}")
    ENV_FILE.write_text("\n".join(new_lines) + "\n", encoding="utf-8")


@router.post("/api/system/daemon/network")
def update_daemon_network(payload: DaemonNetworkUpdate):
    """Persist NEXUSDESK_PORT and NEXUSDESK_HOSTS (always keeping 127.0.0.1 active) to .env."""
    if payload.port < 1024 or payload.port > 65535:
        raise HTTPException(status_code=400, detail="Port must be between 1024 and 65535.")
    raw_list = payload.hosts if payload.hosts is not None else ([payload.host] if payload.host else ["127.0.0.1"])
    cleaned: List[str] = []
    for h in raw_list:
        val = (h or "").strip()
        if not val or any(c in val for c in (" ", "\n", "\r", "=", ";", ",")):
            raise HTTPException(status_code=400, detail=f"Invalid bind host: {val}")
        if val not in cleaned:
            cleaned.append(val)
    if "0.0.0.0" not in cleaned and "127.0.0.1" not in cleaned:
        cleaned.insert(0, "127.0.0.1")
    if not cleaned:
        cleaned = ["127.0.0.1"]
    _upsert_env_keys({
        "NEXUSDESK_PORT": str(payload.port),
        "NEXUSDESK_HOSTS": ",".join(cleaned),
        "NEXUSDESK_HOST": cleaned[0],
    })
    return {
        "ok": True,
        "host": cleaned[0],
        "hosts": cleaned,
        "port": payload.port,
        "restart_required": True,
    }

@router.get("/api/system/daemon/logs")
def get_daemon_logs(lines: int = 40):
    """Fetch recent systemd journal logs (Linux) or local nexusdesk.log (Windows/macOS)."""
    num_lines = min(max(lines, 10), 200)
    if not has_systemd():
        from core.config import BASE_DIR
        log_file = BASE_DIR / "nexusdesk.log"
        if log_file.is_file():
            try:
                content = log_file.read_text(encoding="utf-8", errors="replace").splitlines()
                return {"service": f"nexusdesk ({get_os_name()})", "logs": "\n".join(content[-num_lines:]) or "No logs yet."}
            except Exception as e:
                return {"service": f"nexusdesk ({get_os_name()})", "logs": f"Failed to read nexusdesk.log: {e}"}
        return {"service": f"nexusdesk ({get_os_name()})", "logs": "Running in foreground mode (logs printed to console)."}
    try:
        proc = subprocess.run(
            ["sudo", "-n", "journalctl", "-u", "nexusdesk", "-n", str(num_lines), "--no-pager"],
            capture_output=True,
            text=True,
            timeout=6
        )
        output = proc.stdout.strip()
        if not output and proc.stderr:
            output = proc.stderr.strip()
        return {"service": "nexusdesk.service", "logs": output or "No logs available."}
    except Exception as e:
        return {"service": "nexusdesk.service", "logs": f"Failed to retrieve logs: {e}"}

@router.post("/api/system/restart")
async def restart_nexusdesk_daemon():
    """
    Restart the NexusDesk systemd daemon safely.
    Dispatches the restart in a detached background subprocess after a short delay
    so the HTTP response finishes cleanly before the process is killed.
    """
    await broadcast_event("system_restarting", {
        "message": "NexusDesk daemon restart requested by operator. Reloading in 1s...",
        "service": "nexusdesk.service"
    })

    from core.config import BASE_DIR
    schedule_self_restart(BASE_DIR, service_name="nexusdesk")

    return {
        "status": "restarting",
        "message": "NexusDesk service restart initiated. UI will automatically reconnect upon startup.",
        "reconnect_delay_ms": 3000
    }


@router.get("/api/instances")
def list_instances():
    all_instances = discover_instances()
    result = []
    for k in all_instances:
        ctx = get_instance_user_context(k)
        cfg_path = ctx["home"] / "config.yaml"
        exists = cfg_path.exists()
        agent_count = 0
        if exists:
            try:
                with open(cfg_path, "r") as f:
                    data = yaml.safe_load(f) or {}
                    agent_count = len(data.get("agents", []))
            except Exception:
                pass
        
        engines = detect_user_engines(ctx["user"])
        is_online = any(e.get("daemon_running") for e in engines.values())
        running_engine_count = sum(1 for e in engines.values() if e.get("daemon_running"))
        active_engine_count = sum(1 for e in engines.values() if e.get("daemon_running") or e.get("installed"))

        result.append({
            "key": k,
            "user": ctx["user"],
            "uid": ctx["uid"],
            "label": ctx["label"],
            "badge": ctx["badge"],
            "color": ctx["color"],
            "home": str(ctx["home"]),
            "workspace": str(ctx["workspace"]),
            "has_hermes_config": exists,
            "agent_count": agent_count,
            "is_online": is_online,
            "running_engine_count": running_engine_count,
            "engines": engines,
            "active_engine_count": active_engine_count
        })
    default_key = get_default_instance_key(all_instances) if result else "default"
    return {
        "instances": result,
        "default": default_key,
        "shared_root": str(SHARED_ROOT),
        "sandboxes_dir": str(SANDBOXES_DIR),
        "archives_dir": str(ARCHIVES_DIR),
    }

@router.get("/api/fleet")
def get_fleet_status():
    status = {}
    all_instances = discover_instances()
    for key in all_instances:
        ctx = get_instance_user_context(key)
        home = ctx["home"]
        cfg_file = home / "config.yaml"
        cron_file = home / "cron" / "jobs.json"
        
        cfg = {}
        try:
            if cfg_file.exists():
                with open(cfg_file, "r") as f:
                    cfg = yaml.safe_load(f) or {}
        except Exception:
            pass
                
        cron_count = 0
        try:
            if cron_file.exists():
                with open(cron_file, "r") as f:
                    import json
                    crons = json.load(f).get("jobs", [])
                    cron_count = len(crons)
        except Exception:
            pass
                
        primary_eng, _, _ = resolve_fleet_primary_engine(ctx["user"])
        overrides = get_specialist_overrides()

        agents = []
        for a in cfg.get("agents", []):
            a_name = a.get("name") or ""
            eng_val = (a.get("engine") or primary_eng).lower().strip()
            model_val = a.get("model")
            role_val = a.get("role")
            ov = overrides.get(f"{key.lower()}:{a_name.lower()}") or overrides.get(a_name.lower())
            if isinstance(ov, dict):
                if ov.get("name"):
                    a_name = str(ov["name"]).strip()
                if ov.get("model"):
                    model_val = ov["model"]
                if ov.get("engine"):
                    eng_val = ov["engine"]
                if ov.get("role"):
                    role_val = ov["role"]

            agents.append({
                "name": a_name,
                "role": role_val,
                "model": model_val,
                "fallback_model": a.get("fallback_model"),
                "workspace_dir": a.get("workspace_dir"),
                "engine": eng_val
            })

        engines = detect_user_engines(ctx["user"])
        is_online = any(e.get("daemon_running") or e.get("installed") for e in engines.values())

        # Synthesize Default Primary Agents for any active or installed engines if no config.yaml exists
        if not agents and is_online:
            # Check all running daemons first, or installed engines
            active_engine_keys = [
                eng_id for eng_id, edata in engines.items()
                if edata.get("daemon_running")
            ]
            if not active_engine_keys:
                active_engine_keys = [
                    eng_id for eng_id, edata in engines.items()
                    if edata.get("installed")
                ]
            if not active_engine_keys:
                active_engine_keys = [primary_eng]

            # Generate individual specialist agents for each active engine (e.g. Claude, OpenCode)
            for eng_id in active_engine_keys:
                eng_meta = engines.get(eng_id, {})
                eng_label = eng_meta.get("name") or eng_id.capitalize()
                
                # Format a distinct readable agent name
                _lbl_first = ctx["label"].split()[0] if ctx.get("label") else ""
                if len(active_engine_keys) == 1:
                    def_name = eng_label if (not _lbl_first or _lbl_first.lower() == "default") else f"{_lbl_first} Agent"
                else:
                    def_name = eng_label if (not _lbl_first or _lbl_first.lower() == "default") else f"{_lbl_first} {eng_label.split()[0]}"

                active_model = get_engine_active_model(eng_id, ctx["user"], agent_name=def_name)
                ov_exact = overrides.get(f"{key.lower()}:{def_name.lower()}") or overrides.get(def_name.lower())
                ov_eng = overrides.get(eng_id.lower())
                display_name = def_name
                role_str = f"Autonomous {eng_label} Specialist & Command Console"
                if isinstance(ov_eng, dict) and ov_eng.get("model"):
                    active_model = ov_eng["model"]
                if isinstance(ov_exact, dict):
                    if ov_exact.get("name"):
                        display_name = str(ov_exact["name"]).strip()
                    if ov_exact.get("model"):
                        active_model = ov_exact["model"]
                    if ov_exact.get("role"):
                        role_str = ov_exact["role"]
                    if ov_exact.get("engine"):
                        eng_id = ov_exact["engine"].lower().strip()

                agents.append({
                    "name": display_name,
                    "role": role_str,
                    "model": active_model,
                    "fallback_model": None,
                    "workspace_dir": str(ctx["workspace"]),
                    "engine": eng_id
                })

        # BL-EVO-45: Merge registered Native Endpoint Agents & CLI Registry Agents so /api/fleet matches /api/config/models
        try:
            from routers.agents import load_cli_agents
            existing_names = {str(a.get("name", "")).lower() for a in agents}
            for ca in load_cli_agents(instance_key=key):
                ca_name = str(ca.get("name") or "").strip()
                if not ca_name or ca_name.lower() in existing_names:
                    continue
                existing_names.add(ca_name.lower())
                agents.append({
                    "id": ca.get("id") or ca_name.lower(),
                    "name": ca_name,
                    "role": ca.get("role") or "Autonomous Specialist",
                    "model": ca.get("model") or "",
                    "fallback_model": ca.get("fallback_model"),
                    "workspace_dir": ca.get("workspace_dir") or "",
                    "engine": (ca.get("engine") or "opencode").lower().strip(),
                    "color": ca.get("color") or "#a855f7",
                    "theme": ca.get("theme") or "developer",
                    "voice": ca.get("voice") or {},
                    "is_cli_registry": True,
                })
        except Exception as _ce:
            print(f"[FLEET] Warning merging cli_agents: {_ce}")

        try:
            from services.native_agent.spawner import list_native_agents
            existing_names = {str(a.get("name", "")).lower() for a in agents}
            for na in list_native_agents(include_secrets=False, fleet_key=key):
                na_name = str(na.get("name") or "").strip()
                if not na_name or na_name.lower() in existing_names:
                    continue
                existing_names.add(na_name.lower())
                agents.append({
                    "id": na.get("id"),
                    "name": na_name,
                    "role": na.get("role") or "Autonomous Endpoint Specialist",
                    "model": na.get("model") or "",
                    "fallback_model": (na.get("smart_router") or {}).get("fast_model") or None,
                    "workspace_dir": na.get("workspace_dir") or "",
                    "engine": "native",
                    "color": na.get("color") or "#06b6d4",
                    "theme": na.get("theme") or "native",
                    "voice": na.get("voice") or {},
                    "is_native_agent": True,
                })
        except Exception as _ne:
            print(f"[FLEET] Warning merging native agents: {_ne}")

        resolved_model = cfg.get("model", {}).get("default") or cfg.get("default_model")
        if not resolved_model and is_online:
            resolved_model = get_engine_active_model(primary_eng, ctx["user"])
        elif not resolved_model:
            resolved_model = "none"

        status[key] = {
            "key": key,
            "label": ctx["label"],
            "user": ctx["user"],
            "uid": ctx["uid"],
            "badge": ctx["badge"],
            "home": str(home),
            "agents_count": len(agents),
            "agents": agents,
            "cron_count": cron_count,
            "primary_model": resolved_model,
            "fallback_chain": cfg.get("fallback_providers", []),
            "engines": engines,
            "is_online": is_online
        }
    return status

@router.post("/api/fleet/initialize")
def initialize_fleet_workspace(request: Request, instance: Optional[str] = None):
    from core.config import resolve_instance_key, set_instance_perms
    inst_key = resolve_instance_key(request, instance)
    ctx = get_instance_user_context(inst_key)

    created_paths = []
    # 1. Ensure .hermes directory and default config.yaml exist
    home_dir = ctx["home"]
    if not home_dir.exists():
        home_dir.mkdir(parents=True, exist_ok=True)
        set_instance_perms(home_dir, inst_key)
        created_paths.append(str(home_dir))

    cfg_file = home_dir / "config.yaml"
    if not cfg_file.exists():
        default_cfg = {
            "model": {"default": "poolside/laguna-s-2.1:free", "provider": "abacus"},
            "fallback_providers": [],
            "agents": []
        }
        with open(cfg_file, "w") as f:
            yaml.dump(default_cfg, f, default_flow_style=False)
        set_instance_perms(cfg_file, inst_key)
        created_paths.append(str(cfg_file))

    # 2. Ensure root workspace and agent subdirectories exist
    ws_root = ctx["workspace"]
    if not ws_root.exists():
        ws_root.mkdir(parents=True, exist_ok=True)
        set_instance_perms(ws_root, inst_key)
        created_paths.append(str(ws_root))

    # Check agents in config or synthesize default agent
    try:
        with open(cfg_file, "r") as f:
            cfg = yaml.safe_load(f) or {}
    except Exception:
        cfg = {}

    agents = cfg.get("agents", [])
    if not agents:
        def_name = f"{ctx['label'].split()[0]} Agent" if ctx.get("label") else "Default Agent"
        agents = [{"name": def_name, "role": "Primary Autonomous Specialist & Command Console"}]

    for ag in agents:
        raw_name = ag.get("name", "agent")
        import re
        slug = re.sub(r'[^a-zA-Z0-9_\-]', '_', raw_name.lower().strip())
        ag_ws = ag.get("workspace_dir") or (ws_root / slug)
        ag_path = Path(ag_ws)
        if not ag_path.exists():
            ag_path.mkdir(parents=True, exist_ok=True)
            set_instance_perms(ag_path, inst_key)
            created_paths.append(str(ag_path))

        # Ensure starter memory
        mem_dir = ag_path / "memory"
        if not mem_dir.exists():
            mem_dir.mkdir(parents=True, exist_ok=True)
            set_instance_perms(mem_dir, inst_key)
        mem_file = mem_dir / "MEMORY.md"
        if not mem_file.exists():
            mem_file.write_text(f"# {raw_name} Memory\n\nRole: {ag.get('role', 'Autonomous Specialist')}\nInitialized via NexusDesk.\n", encoding="utf-8")
            set_instance_perms(mem_file, inst_key)
            created_paths.append(str(mem_file))

    return {
        "status": "initialized",
        "instance": inst_key,
        "user": ctx["user"],
        "workspace": str(ws_root),
        "created_paths": created_paths
    }



# ----------------- Safe In-App Git Updater & What's New -----------------

@router.get("/api/system/updates/check")
def check_system_updates():
    """Check if the local git repository is behind its upstream remote."""
    import sys
    from core.config import BASE_DIR
    try:
        subprocess.run(["git", "fetch", "origin"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=15)
        cur = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=5)
        rem = subprocess.run(["git", "rev-parse", "--short", "@{u}"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=5)
        cnt = subprocess.run(["git", "rev-list", "--count", "HEAD..@{u}"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=5)
        log = subprocess.run(["git", "log", "--oneline", "-n", "10", "HEAD..@{u}"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=5)
        st = subprocess.run(["git", "status", "--porcelain", "-uno"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=5)

        behind = int(cnt.stdout.strip()) if cnt.returncode == 0 and cnt.stdout.strip().isdigit() else 0
        commits = [line.strip() for line in log.stdout.splitlines() if line.strip()] if log.returncode == 0 else []
        return {
            "ok": True,
            "available": behind > 0,
            "behind_count": behind,
            "current_commit": cur.stdout.strip() or "unknown",
            "remote_commit": rem.stdout.strip() or "unknown",
            "dirty": bool(st.stdout.strip()),
            "incoming_commits": commits,
            "version": APP_VERSION,
        }
    except Exception as e:
        return {"ok": False, "available": False, "behind_count": 0, "error": str(e), "version": APP_VERSION}


@router.post("/api/system/updates/apply")
def apply_system_updates():
    """Safely run `git pull --ff-only`, install requirements, and rebuild frontend."""
    import shutil
    import sys
    from core.config import BASE_DIR
    st = subprocess.run(["git", "status", "--porcelain", "-uno"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=5)
    dirty_lines = [line.strip() for line in st.stdout.splitlines() if line.strip()]
    if dirty_lines:
        files_preview = ", ".join(dirty_lines[:5])
        raise HTTPException(
            status_code=409,
            detail=f"Local uncommitted changes detected ({files_preview}). Run 'git stash && git pull' once on the host."
        )

    pull = subprocess.run(["git", "pull", "--ff-only"], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=60)
    if pull.returncode != 0:
        raise HTTPException(status_code=500, detail=(pull.stderr or pull.stdout or "git pull --ff-only failed").strip())

    req_file = BASE_DIR / "requirements.txt"
    if req_file.is_file():
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", str(req_file)], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=120)

    wa_pkg = BASE_DIR / "backend" / "services" / "whatsapp" / "package.json"
    if wa_pkg.is_file() and shutil.which("npm"):
        subprocess.run(["npm", "install", "--omit=dev", "--no-audit", "--no-fund", "--silent"], cwd=str(wa_pkg.parent), capture_output=True, text=True, timeout=120)

    build_script = BASE_DIR / "frontend" / "build.py"
    if build_script.is_file():
        subprocess.run([sys.executable, str(build_script)], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=60)

    return {
        "status": "updated",
        "output": (pull.stdout or "Already up to date.").strip(),
        "restart_required": True,
    }


@router.get("/api/system/updates/changelog")
def get_system_changelog():
    """Return CHANGELOG.md contents for the What's New viewer."""
    from core.config import BASE_DIR
    cl = BASE_DIR / "CHANGELOG.md"
    if not cl.is_file():
        return {"content": "No CHANGELOG.md found."}
    return {"content": cl.read_text(encoding="utf-8")[:16000]}
