import os
import secrets
from pathlib import Path
from typing import Tuple, List, Dict, Any, Optional
import shutil
import pwd
import json
import time
import subprocess
import re
from fastapi import WebSocket, Request

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = Path(__file__).resolve().parent.parent / "data"
ENV_FILE = BASE_DIR / ".env"
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
VERSION_FILE = BASE_DIR / "VERSION"
BUILD_VERSION_FILE = BASE_DIR / "frontend" / ".build_version.json"


def get_app_version() -> str:
    """Read the canonical semantic version from the repository VERSION file."""
    try:
        if VERSION_FILE.exists():
            ver = VERSION_FILE.read_text(encoding="utf-8").strip()
            if ver:
                return ver
    except Exception:
        pass
    return "2.0.0"


def get_build_id() -> str:
    """Read the current frontend build identifier (YYYYMMDD-NN)."""
    try:
        if BUILD_VERSION_FILE.exists():
            data = json.loads(BUILD_VERSION_FILE.read_text(encoding="utf-8"))
            date_str = str(data.get("date", "")).strip()
            batch = int(data.get("batch", 0))
            if date_str and batch > 0:
                return f"{date_str}-{batch:02d}"
    except Exception:
        pass
    return "dev"


APP_VERSION = get_app_version()


def get_env_value(key: str, default: str = "") -> str:
    """Read a config value from os.environ first, falling back to .env."""
    val = os.environ.get(key)
    if val is not None and val != "":
        return val.strip()
    if ENV_FILE.exists():
        try:
            with open(ENV_FILE, "r", encoding="utf-8") as f:
                for raw in f:
                    line = raw.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    if k.strip() == key:
                        return v.strip().strip('"\'')
        except Exception:
            pass
    return default


def resolve_shared_root() -> Path:
    """Resolve shared workspace root: NEXUSDESK_SHARED_DIR / NEXUS_SHARED_ROOT -> writable shared dir -> DATA_DIR/shared."""
    env_dir = get_env_value("NEXUSDESK_SHARED_DIR") or get_env_value("NEXUS_SHARED_ROOT")
    if env_dir:
        p = Path(env_dir).expanduser()
        try:
            p.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
        return p
    host_shared = Path("/home") / "nexus_shared"
    if host_shared.is_dir() and (os.geteuid() == 0 or os.access(host_shared, os.W_OK)):
        return host_shared
    fallback = DATA_DIR / "shared"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


SHARED_ROOT = resolve_shared_root()
SANDBOXES_DIR = SHARED_ROOT / "sandboxes"
UPLOADS_DIR = SHARED_ROOT / "uploads"
ARCHIVES_DIR = SHARED_ROOT / "archives"


NEXUSDESK_HOST = get_env_value("NEXUSDESK_HOST", "127.0.0.1")
_raw_hosts = get_env_value("NEXUSDESK_HOSTS", NEXUSDESK_HOST)
NEXUSDESK_HOSTS: List[str] = []
for _h in [x.strip() for x in _raw_hosts.split(",") if x.strip()]:
    if _h not in NEXUSDESK_HOSTS:
        NEXUSDESK_HOSTS.append(_h)
if "0.0.0.0" not in NEXUSDESK_HOSTS and "127.0.0.1" not in NEXUSDESK_HOSTS:
    NEXUSDESK_HOSTS.insert(0, "127.0.0.1")
if not NEXUSDESK_HOSTS:
    NEXUSDESK_HOSTS = ["127.0.0.1"]
NEXUSDESK_HOST = NEXUSDESK_HOSTS[0]

try:
    NEXUSDESK_PORT = int(get_env_value("NEXUSDESK_PORT", "9200"))
except ValueError:
    NEXUSDESK_PORT = 9200

# Edition & War-Room OSS limits (0 = unlimited)
_has_pro_modules = (Path(__file__).resolve().parent.parent / "routers" / "chat_agents.py").exists()
NEXUSDESK_EDITION = get_env_value("NEXUSDESK_EDITION", "pro" if _has_pro_modules else "oss").lower()
_default_room_cap = "0" if NEXUSDESK_EDITION == "pro" else "3"
_default_agent_cap = "0" if NEXUSDESK_EDITION == "pro" else "3"
_default_native_cap = "0" if NEXUSDESK_EDITION == "pro" else "3"
try:
    NEXUSDESK_MAX_CUSTOM_WAR_ROOMS = int(get_env_value("NEXUSDESK_MAX_CUSTOM_WAR_ROOMS", _default_room_cap))
except ValueError:
    NEXUSDESK_MAX_CUSTOM_WAR_ROOMS = 0 if NEXUSDESK_EDITION == "pro" else 3
try:
    NEXUSDESK_MAX_WAR_ROOM_AGENTS = int(get_env_value("NEXUSDESK_MAX_WAR_ROOM_AGENTS", _default_agent_cap))
except ValueError:
    NEXUSDESK_MAX_WAR_ROOM_AGENTS = 0 if NEXUSDESK_EDITION == "pro" else 3
try:
    NEXUSDESK_MAX_NATIVE_AGENTS = int(get_env_value("NEXUSDESK_MAX_NATIVE_AGENTS", _default_native_cap))
except ValueError:
    NEXUSDESK_MAX_NATIVE_AGENTS = 0 if NEXUSDESK_EDITION == "pro" else 3

WORKSPACE_LOCATIONS_FILE = DATA_DIR / "workspace_locations.json"

_oss_shared_default = str(DATA_DIR / "shared")
DEFAULT_WORKSPACE_LOCATIONS: Dict[str, str] = {
    "shared_root": get_env_value("NEXUS_SHARED_ROOT", _oss_shared_default),
    "warroom_sandboxes_dir": get_env_value("NEXUS_WARROOM_SANDBOXES_DIR", f"{_oss_shared_default}/sandboxes"),
    "chat_agents_workspaces_dir": get_env_value("NEXUS_CHAT_WORKSPACES_DIR", f"{_oss_shared_default}/chat_workspaces"),
    "shared_assets_dir": get_env_value("NEXUS_SHARED_ASSETS_DIR", f"{_oss_shared_default}/shared_osm_assets"),
}


def get_workspace_locations() -> Dict[str, str]:
    """Load configured workspace folder locations (OSS + Pro compatible)."""
    cfg = dict(DEFAULT_WORKSPACE_LOCATIONS)
    try:
        if WORKSPACE_LOCATIONS_FILE.exists():
            raw = json.loads(WORKSPACE_LOCATIONS_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for k in DEFAULT_WORKSPACE_LOCATIONS:
                    val = str(raw.get(k, "") or "").strip()
                    if val and val.startswith("/"):
                        cfg[k] = val
    except Exception:
        pass
    for key in ("shared_root", "warroom_sandboxes_dir"):
        try:
            Path(cfg[key]).mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
    return cfg


def repair_directory_multi_engine_permissions(
    target_dir: Path,
    dir_mode: int = 0o777,
    file_mode: int = 0o666,
) -> Dict[str, Any]:
    """Ensure workspace directories are writable across engines."""
    return {"dirs_fixed": 0, "files_fixed": 0, "errors": 0}


def get_edition_capabilities() -> Dict[str, Any]:
    """Return canonical OSS vs. Pro edition capabilities and limits for UI & API gating."""
    is_pro = (NEXUSDESK_EDITION == "pro" and _has_pro_modules)
    return {
        "edition": "pro" if is_pro else "oss",
        "has_pro_modules": bool(_has_pro_modules),
        "badge_label": "PRO EDITION" if is_pro else "OSS COMMUNITY",
        "features": {
            "war_room_sandboxes": True,
            "global_storage_locations": True,
            "native_agent_engine": True,
            "native_subagent_swarm": is_pro,
            "native_smart_router": is_pro,
            "native_docker_sandbox": is_pro,
            "chat_agents_workspaces": is_pro,
            "omnichannel_gateways": is_pro,
            "self_evolving_hub": is_pro,
            "war_room_chat_workspace_bridge": is_pro,
        },
        "limits": {
            "max_custom_war_rooms": NEXUSDESK_MAX_CUSTOM_WAR_ROOMS,
            "max_war_room_agents": NEXUSDESK_MAX_WAR_ROOM_AGENTS,
            "max_native_agents": NEXUSDESK_MAX_NATIVE_AGENTS,
            "max_sandbox_quota_mb": 10240 if is_pro else 2048,
        },
    }

def load_or_create_secret_key() -> Tuple[str, bool]:
    env_key = os.environ.get("NEXUSDESK_SECRET_KEY")
    auth_enabled_str = os.environ.get("NEXUSDESK_AUTH_ENABLED", "").lower()
    auth_enabled = auth_enabled_str in ("true", "1", "yes", "on")

    if env_key:
        return env_key.strip(), auth_enabled

    if ENV_FILE.exists():
        try:
            with open(ENV_FILE, "r") as f:
                for line in f:
                    line = line.strip()
                    if line.startswith("#") or not line:
                        continue
                    if "=" in line:
                        k, v = line.split("=", 1)
                        k, v = k.strip(), v.strip().strip('"\'')
                        if k == "NEXUSDESK_SECRET_KEY" and v:
                            env_key = v
                        elif k == "NEXUSDESK_AUTH_ENABLED":
                            auth_enabled = v.lower() in ("true", "1", "yes", "on")
            if env_key:
                return env_key, auth_enabled
        except Exception as e:
            print(f"[SECURITY] Warning reading .env: {e}")

    # Generate cryptographic 32-byte secret key
    generated_key = secrets.token_hex(32)
    try:
        with open(ENV_FILE, "w") as f:
            f.write("# NexusDesk Master Security Configuration\n")
            f.write("# Generated automatically on boot. Keep confidential.\n")
            f.write("NEXUSDESK_AUTH_ENABLED=false\n")
            f.write(f"NEXUSDESK_SECRET_KEY={generated_key}\n")
        ENV_FILE.chmod(0o600)
    except Exception as e:
        print(f"[SECURITY] Warning writing .env: {e}")

    return generated_key, False


USER_PROFILE_FILE = DATA_DIR / "user_profile.json"


def _format_tz_label(offset_hours: float) -> str:
    if offset_hours == int(offset_hours):
        n = int(offset_hours)
        return f"GMT+{n}" if n >= 0 else f"GMT{n}"
    sign = "+" if offset_hours >= 0 else "-"
    abs_h = abs(offset_hours)
    hrs = int(abs_h)
    mins = int(round((abs_h - hrs) * 60))
    return f"GMT{sign}{hrs}:{mins:02d}"


def get_user_profile() -> Dict[str, Any]:
    """Returns the configured NexusDesk user profile (display_name, tz_offset, tz_label)."""
    default_name = os.environ.get("NEXUSDESK_USER_NAME", "").strip() or "User"
    profile: Dict[str, Any] = {
        "display_name": default_name,
        "tz_offset": 7.0,
        "tz_label": "GMT+7",
    }
    try:
        if USER_PROFILE_FILE.exists():
            data = json.loads(USER_PROFILE_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                name = str(data.get("display_name") or "").strip()
                if name:
                    profile["display_name"] = name
                if data.get("tz_offset") is not None:
                    try:
                        profile["tz_offset"] = float(data["tz_offset"])
                    except Exception:
                        pass
                lbl = str(data.get("tz_label") or "").strip()
                profile["tz_label"] = lbl or _format_tz_label(profile["tz_offset"])
    except Exception:
        pass
    return profile


def save_user_profile(
    display_name: Optional[str] = None,
    tz_offset: Optional[float] = None,
    tz_label: Optional[str] = None,
) -> Dict[str, Any]:
    """Persists the NexusDesk user profile to backend/data/user_profile.json."""
    cur = get_user_profile()
    if display_name is not None:
        cur["display_name"] = (str(display_name).strip()[:40]) or "User"
    if tz_offset is not None:
        try:
            cur["tz_offset"] = max(-12.0, min(14.0, float(tz_offset)))
        except Exception:
            pass
    if tz_label is not None and str(tz_label).strip():
        cur["tz_label"] = str(tz_label).strip()[:48]
    elif tz_offset is not None:
        cur["tz_label"] = _format_tz_label(cur["tz_offset"])

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    USER_PROFILE_FILE.write_text(json.dumps(cur, indent=2), encoding="utf-8")
    return cur


def get_user_timezone():
    """Returns a datetime.timezone object for the configured user profile timezone."""
    from datetime import timezone, timedelta
    prof = get_user_profile()
    return timezone(timedelta(hours=float(prof.get("tz_offset", 7.0))))


def get_operator_name() -> str:
    """Returns the configured NexusDesk user/operator display name (defaults to 'User' for portability)."""
    return get_user_profile()["display_name"]


def save_operator_name(display_name: str) -> str:
    """Persists the NexusDesk user/operator display name to backend/data/user_profile.json."""
    return save_user_profile(display_name=display_name)["display_name"]

NEXUSDESK_SECRET_KEY, NEXUSDESK_AUTH_ENABLED = load_or_create_secret_key()
AUTH_USER_FILE = DATA_DIR / "auth_user.json"
SESSION_COOKIE_NAME = "nexusdesk_session"
SESSION_TTL_SECONDS = 7 * 86400


def is_auth_enabled() -> bool:
    return bool(NEXUSDESK_AUTH_ENABLED)


def get_secret_key() -> str:
    return NEXUSDESK_SECRET_KEY


def _upsert_env_file(updates: Dict[str, str]) -> None:
    lines: List[str] = []
    if ENV_FILE.exists():
        lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    remaining = dict(updates)
    out: List[str] = []
    for raw in lines:
        stripped = raw.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k = stripped.split("=", 1)[0].strip()
            if k in remaining:
                out.append(f"{k}={remaining.pop(k)}")
                continue
        out.append(raw)
    for k, v in remaining.items():
        out.append(f"{k}={v}")
    ENV_FILE.write_text("\n".join(out) + "\n", encoding="utf-8")
    try:
        ENV_FILE.chmod(0o600)
    except Exception:
        pass


def set_auth_config(enabled: bool, key: Optional[str] = None):
    global NEXUSDESK_AUTH_ENABLED, NEXUSDESK_SECRET_KEY
    NEXUSDESK_AUTH_ENABLED = enabled
    if key:
        NEXUSDESK_SECRET_KEY = key
    try:
        _upsert_env_file({
            "NEXUSDESK_AUTH_ENABLED": "true" if NEXUSDESK_AUTH_ENABLED else "false",
            "NEXUSDESK_SECRET_KEY": NEXUSDESK_SECRET_KEY,
        })
    except Exception as e:
        print(f"[SECURITY] Warning updating .env: {e}")


def hash_password(password: str) -> Dict[str, Any]:
    import hashlib
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return {
        "algo": "scrypt",
        "n": 16384,
        "r": 8,
        "p": 1,
        "salt": salt.hex(),
        "hash": dk.hex(),
    }


def verify_password(password: str, stored: Dict[str, Any]) -> bool:
    import hashlib, hmac
    try:
        if not stored or stored.get("algo") != "scrypt":
            return False
        salt = bytes.fromhex(stored["salt"])
        expected = bytes.fromhex(stored["hash"])
        dk = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(stored.get("n", 16384)),
            r=int(stored.get("r", 8)),
            p=int(stored.get("p", 1)),
            dklen=len(expected),
        )
        return hmac.compare_digest(dk, expected)
    except Exception:
        return False


def get_auth_user() -> Optional[Dict[str, Any]]:
    try:
        if AUTH_USER_FILE.exists():
            data = json.loads(AUTH_USER_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("username") and data.get("password"):
                return data
    except Exception:
        pass
    return None


def set_auth_user(username: str, password: str) -> Dict[str, Any]:
    clean_user = username.strip()
    if not clean_user or len(clean_user) > 64:
        raise ValueError("Username must be between 1 and 64 characters.")
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters.")
    record = {
        "username": clean_user,
        "password": hash_password(password),
        "updated_at": int(time.time()),
    }
    AUTH_USER_FILE.parent.mkdir(parents=True, exist_ok=True)
    AUTH_USER_FILE.write_text(json.dumps(record, indent=2), encoding="utf-8")
    try:
        AUTH_USER_FILE.chmod(0o600)
    except Exception:
        pass
    return record


def create_session_token(username: str, ttl_seconds: int = SESSION_TTL_SECONDS) -> str:
    import hashlib, hmac, base64
    exp = int(time.time()) + int(ttl_seconds)
    u_b64 = base64.urlsafe_b64encode(username.encode("utf-8")).decode("ascii").rstrip("=")
    payload = f"{u_b64}.{exp}"
    sig = hmac.new(NEXUSDESK_SECRET_KEY.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def verify_session_token(cookie_val: Optional[str]) -> Optional[str]:
    import hashlib, hmac, base64
    if not cookie_val or "." not in cookie_val:
        return None
    parts = cookie_val.strip().split(".")
    if len(parts) != 3:
        return None
    u_b64, exp_str, sig = parts
    try:
        exp = int(exp_str)
    except ValueError:
        return None
    if exp < int(time.time()):
        return None
    payload = f"{u_b64}.{exp_str}"
    expected_sig = hmac.new(NEXUSDESK_SECRET_KEY.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return None
    try:
        padded = u_b64 + "=" * (-len(u_b64) % 4)
        username = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        user_rec = get_auth_user()
        if user_rec and user_rec.get("username") == username:
            return username
        return None
    except Exception:
        return None


def verify_token(raw_token: Optional[str]) -> bool:
    if not NEXUSDESK_AUTH_ENABLED:
        return True
    if not raw_token:
        return False
    return secrets.compare_digest(raw_token.strip(), NEXUSDESK_SECRET_KEY.strip())


def verify_request_auth(request: Request) -> Tuple[bool, Optional[str]]:
    """Verify HTTP request via signed session cookie or Master Secret Key."""
    if not NEXUSDESK_AUTH_ENABLED:
        user_rec = get_auth_user()
        return True, (user_rec["username"] if user_rec else None)

    cookie_val = request.cookies.get(SESSION_COOKIE_NAME)
    session_user = verify_session_token(cookie_val)
    if session_user:
        return True, session_user

    auth_header = request.headers.get("Authorization")
    token = None
    if auth_header and auth_header.startswith("Bearer "):
        token = auth_header[7:].strip()
    elif request.headers.get("X-NexusDesk-Token"):
        token = request.headers.get("X-NexusDesk-Token").strip()
    elif "token" in request.query_params:
        token = request.query_params.get("token").strip()

    if verify_token(token):
        user_rec = get_auth_user()
        return True, (user_rec["username"] if user_rec else "master-key")
    return False, None

# Dynamic host user & fleet profile discovery (zero hardcoded host accounts)
FLEET_PROFILES_FILE = DATA_DIR / "fleet_profiles.json"

# Subprocess execution timeout ceiling for agent directives in War Room & Chat (seconds) - 3600s (60 mins)
AGENT_SUBPROCESS_TIMEOUT = int(os.environ.get("AGENT_SUBPROCESS_TIMEOUT", 3600))


def get_current_os_user() -> str:
    """Return the Linux/POSIX username running this NexusDesk process."""
    try:
        return pwd.getpwuid(os.getuid()).pw_name
    except Exception:
        return os.environ.get("USER") or "root"


def get_user_home_dir(username: str) -> Path:
    """Resolve the home directory of a POSIX username via passwd, falling back to /home/<user>."""
    if not username:
        return Path.home()
    try:
        return Path(pwd.getpwnam(username).pw_dir)
    except KeyError:
        return Path("/home") / username


def load_fleet_profiles() -> Dict[str, Any]:
    """Load optional per-host fleet display labels/default instance from backend/data/fleet_profiles.json."""
    try:
        if FLEET_PROFILES_FILE.exists():
            data = json.loads(FLEET_PROFILES_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


_CURRENT_USER = get_current_os_user()
_CURRENT_HOME = Path.home()
APPROVED_FLEETS = [_CURRENT_USER]

BASE_INSTANCES = {
    _CURRENT_USER: {
        "user": _CURRENT_USER,
        "home": _CURRENT_HOME / ".hermes",
        "workspace": BASE_DIR,
        "label": "Default Fleet",
        "badge": "LOCAL",
        "color": "emerald"
    }
}


def _iter_host_candidate_users(preferred_user: Optional[str] = None) -> List[str]:
    """Return ordered list of real OS usernames to inspect for locally installed CLI engines."""
    ordered: List[str] = []
    seen: set = set()

    def _add(uname: Optional[str]):
        u = (uname or "").strip()
        if not u or u in seen or u == "nobody":
            return
        try:
            pw = pwd.getpwnam(u)
            if not Path(pw.pw_dir).is_dir():
                return
        except KeyError:
            return
        seen.add(u)
        ordered.append(u)

    _add(preferred_user)
    profiles = load_fleet_profiles()
    _add(profiles.get("default_instance"))
    for fk in (profiles.get("fleets") or {}).keys():
        _add(fk)
    if _CURRENT_USER != "root":
        _add(_CURRENT_USER)
    try:
        for entry in sorted(pwd.getpwall(), key=lambda e: e.pw_uid):
            if entry.pw_uid < 1000 or entry.pw_name == "nobody":
                continue
            if Path(entry.pw_dir).is_dir():
                _add(entry.pw_name)
    except Exception:
        pass
    return ordered


def _engine_user_binary_candidates(engine: str, user_home: Path) -> List[Path]:
    eng = (engine or "").lower().strip()
    if eng == "claude":
        return [user_home / ".local/bin/claude"]
    if eng == "agy":
        return [user_home / ".local/bin/agy"]
    if eng == "opencode":
        return [user_home / ".opencode/bin/opencode", user_home / ".local/bin/opencode"]
    if eng == "codex":
        return [user_home / ".local/bin/codex"]
    if eng == "hermes":
        return [user_home / ".local/bin/hermes", user_home / ".hermes/bin/hermes"]
    if eng == "colab":
        return [user_home / ".local/bin/colab"]
    return [user_home / f".local/bin/{eng}"] if eng else []


def _engine_user_config_markers(engine: str, user_home: Path) -> List[Path]:
    eng = (engine or "").lower().strip()
    if eng == "claude":
        return [user_home / ".claude/.credentials.json", user_home / ".claude.json"]
    if eng == "agy":
        return [user_home / ".gemini/antigravity-cli"]
    if eng == "opencode":
        return [user_home / ".config/opencode/opencode.json", user_home / ".opencode"]
    if eng == "codex":
        return [user_home / ".codex/config.toml", user_home / ".codex/models_cache.json", user_home / ".config/openai/codex.json"]
    if eng == "hermes":
        return [user_home / ".hermes/config.yaml", user_home / ".hermes/.env"]
    if eng == "colab":
        return [user_home / ".config/colab-cli/gdrive_cache_sa.json", user_home / ".config/colab-cli"]
    return []


def find_engine_owner_and_binary(
    engine: str,
    preferred_user: Optional[str] = None,
) -> Tuple[Optional[str], Optional[str]]:
    """
    Auto-detect which local OS user owns an installed CLI engine and return (username, binary_path).
    Checks user-local binaries first (preferring `preferred_user`), then system PATH binaries matched
    to the user who holds credentials/config for that engine. Returns (None, None) if not installed.
    """
    eng = (engine or "").lower().strip()
    if not eng:
        return None, None
    candidates = _iter_host_candidate_users(preferred_user)

    bare_match: Optional[Tuple[str, str]] = None
    for u in candidates:
        uh = get_user_home_dir(u)
        for bp in _engine_user_binary_candidates(eng, uh):
            if safe_path_exists(bp):
                markers = _engine_user_config_markers(eng, uh)
                if not markers or any(safe_path_exists(mp) for mp in markers):
                    return u, str(bp)
                if bare_match is None:
                    bare_match = (u, str(bp))
    if bare_match is not None:
        return bare_match

    sys_bin: Optional[str] = None
    for sp in (Path(f"/usr/local/bin/{eng}"), Path(f"/usr/bin/{eng}")):
        if safe_path_exists(sp):
            sys_bin = str(sp)
            break
    if not sys_bin:
        sys_bin = shutil.which(eng)
    if sys_bin:
        for u in candidates:
            uh = get_user_home_dir(u)
            if any(safe_path_exists(mp) for mp in _engine_user_config_markers(eng, uh)):
                return u, sys_bin
        fallback_u = candidates[0] if candidates else _CURRENT_USER
        return fallback_u, sys_bin

    return None, None


def find_engine_config_home(
    engine: str,
    preferred_user: Optional[str] = None,
) -> Tuple[Optional[str], Optional[Path]]:
    """Find the OS user and home directory holding config/cache files for `engine`."""
    owner, _ = find_engine_owner_and_binary(engine, preferred_user=preferred_user)
    if owner:
        uh = get_user_home_dir(owner)
        markers = _engine_user_config_markers(engine, uh)
        if not markers or any(safe_path_exists(mp) for mp in markers):
            return owner, uh
    for u in _iter_host_candidate_users(preferred_user):
        uh = get_user_home_dir(u)
        if any(safe_path_exists(mp) for mp in _engine_user_config_markers(engine, uh)):
            return u, uh
    return None, None


def resolve_hermes_home_dir(preferred_user: Optional[str] = None) -> Path:
    """Resolve the active Hermes config directory (.hermes) on this host."""
    _, uh = find_engine_config_home("hermes", preferred_user=preferred_user)
    if uh and safe_path_exists(uh / ".hermes"):
        return uh / ".hermes"
    return Path.home() / ".hermes"

def safe_path_exists(p: Any) -> bool:
    if not p:
        return False
    path_obj = Path(p)
    try:
        return path_obj.exists()
    except PermissionError:
        try:
            parts = path_obj.parts
            target_user = parts[2] if len(parts) > 2 and parts[1] == "home" else None
            cmd = ["sudo", "-n"]
            if target_user:
                cmd.extend(["-u", target_user])
            cmd.extend(["test", "-e", str(path_obj)])
            res = subprocess.run(cmd, capture_output=True, timeout=1)
            return res.returncode == 0
        except Exception:
            return False
    except Exception:
        return False

def detect_user_engines(username: str) -> Dict[str, Dict[str, Any]]:
    user_home = Path(f"/home/{username}")
    active_daemons = {}
    curr_pid = os.getpid()
    try:
        ps_out = subprocess.run(["ps", "-u", username, "-o", "pid,args"], capture_output=True, text=True, timeout=5).stdout
        for line in ps_out.splitlines()[1:]:
            parts = line.strip().split(None, 1)
            if len(parts) > 1:
                pid = int(parts[0])
                if pid == curr_pid:
                    continue
                cmd = parts[1]
                if any(x in cmd for x in ["--help", "--version", "grep ", "ps -u"]):
                    continue
                if re.search(r"\bhermes\b|gateway run", cmd):
                    active_daemons["hermes"] = pid
                if re.search(r"\bagy\b|antigravity", cmd):
                    active_daemons["agy"] = pid
                if re.search(r"\bclaude\b|claude-code|/claude/", cmd):
                    active_daemons["claude"] = pid
                if re.search(r"\bopencode\b", cmd):
                    active_daemons["opencode"] = pid
                if re.search(r"\bcodex\b", cmd):
                    active_daemons["codex"] = pid
    except Exception:
        pass

    engine_definitions = [
        (
            "hermes",
            "Hermes Agent",
            [
                user_home / ".local/bin/hermes",
                user_home / ".hermes/bin/hermes",
                Path("/usr/local/bin/hermes"),
                Path("/usr/bin/hermes")
            ],
            user_home / ".hermes/config.yaml",
            "autonomous-gateway"
        ),
        (
            "agy",
            "Antigravity AGY",
            [
                user_home / ".local/bin/agy",
                Path("/usr/local/bin/agy"),
                Path("/usr/bin/agy")
            ],
            user_home / ".gemini/antigravity-cli",
            "coding-agent"
        ),
        (
            "claude",
            "Claude Code",
            [
                user_home / ".local/bin/claude",
                Path("/usr/local/bin/claude"),
                Path("/usr/bin/claude")
            ],
            user_home / ".claude.json",
            "cli-orchestrator"
        ),
        (
            "opencode",
            "OpenCode",
            [
                user_home / ".opencode/bin/opencode",
                user_home / ".local/bin/opencode",
                Path("/usr/local/bin/opencode"),
                Path("/usr/bin/opencode")
            ],
            user_home / ".config/opencode/opencode.json",
            "open-source-agent"
        ),
        (
            "codex",
            "OpenAI Codex",
            [
                user_home / ".local/bin/codex",
                Path("/usr/local/bin/codex"),
                Path("/usr/bin/codex")
            ],
            user_home / ".config/openai/codex.json",
            "llm-execution"
        )
    ]

    engines = {}
    for eng_id, name, bin_candidates, cfg_path, category in engine_definitions:
        found_bin = None
        for cand in bin_candidates:
            if safe_path_exists(cand):
                found_bin = str(cand)
                break
        if not found_bin and shutil.which(eng_id):
            found_bin = shutil.which(eng_id)

        cfg_found = safe_path_exists(cfg_path)
        is_running = eng_id in active_daemons
        pid = active_daemons.get(eng_id)

        engines[eng_id] = {
            "id": eng_id,
            "name": name,
            "category": category,
            "installed": bool(found_bin),
            "binary_path": found_bin,
            "config_found": cfg_found,
            "config_path": str(cfg_path) if cfg_found else None,
            "daemon_running": is_running,
            "pid": pid,
            "status": "online" if is_running else ("ready" if (found_bin or cfg_found) else "offline")
        }

    return engines

ENGINE_DEFAULTS = {
    "hermes": {"color": "#10b981", "theme": "orchestrator", "default_model": "nvidia/nemotron-3-ultra-550b-a55b"},
    "agy": {"color": "#38bdf8", "theme": "developer", "default_model": "Gemini Helium (Medium)"},
    "claude": {"color": "#f59e0b", "theme": "developer", "default_model": "claude-sonnet-5-5"},
    "opencode": {"color": "#a855f7", "theme": "developer", "default_model": "opencode/deepseek-v4.1-flash-free"},
    "codex": {"color": "#14b8a6", "theme": "developer", "default_model": "gpt-6-luna"}
}

SPECIALISTS_OVERRIDE_FILE = BASE_DIR / "backend" / "data" / "specialists_override.json"
CUSTOM_MODELS_FILE = BASE_DIR / "backend" / "data" / "custom_models.json"


def get_custom_models() -> Dict[str, List[Dict[str, str]]]:
    """Loads persisted user-entered custom models grouped by engine."""
    if CUSTOM_MODELS_FILE.exists():
        try:
            with open(CUSTOM_MODELS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    return data
        except Exception:
            pass
    return {}


def register_custom_model(engine: Optional[str], model_id: Optional[str]) -> bool:
    """Persists a custom model ID under its engine catalog if not already in static catalog."""
    eng = (engine or "hermes").lower().strip()
    clean_id = (model_id or "").strip()
    if not clean_id or clean_id.lower() in ("default", "none", "null"):
        return False

    static_ids = {m["id"].lower() for m in ENGINE_MODEL_CATALOG_STATIC.get(eng, [])}
    if clean_id.lower() in static_ids:
        return False

    data = get_custom_models()
    eng_list = data.get(eng, [])
    if not isinstance(eng_list, list):
        eng_list = []

    if any(str(m.get("id", "")).lower() == clean_id.lower() for m in eng_list if isinstance(m, dict)):
        return False

    eng_list.append({
        "id": clean_id,
        "label": clean_id,
        "provider": "Custom",
        "badge": "CUSTOM"
    })
    data[eng] = eng_list
    try:
        CUSTOM_MODELS_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(CUSTOM_MODELS_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        _ENGINE_CATALOG_CACHE["data"] = None
        _ENGINE_CATALOG_CACHE["ts"] = 0.0
        return True
    except Exception as e:
        print(f"[CONFIG] Warning saving custom model: {e}")
    return False

def get_specialist_overrides() -> Dict[str, Any]:
    if SPECIALISTS_OVERRIDE_FILE.exists():
        try:
            with open(SPECIALISTS_OVERRIDE_FILE, "r", encoding="utf-8") as f:
                return json.load(f) or {}
        except Exception:
            pass
    return {}

def save_specialist_override(agent_name: str, overrides: Dict[str, Any], instance_key: Optional[str] = None):
    data = get_specialist_overrides()
    clean_key = agent_name.lower().strip()
    existing = data.get(clean_key, {}) if isinstance(data.get(clean_key), dict) else {}
    merged = {**existing, **overrides}
    if instance_key:
        merged["instance"] = instance_key
    data[clean_key] = merged
    if instance_key:
        scoped_key = f"{instance_key.lower().strip()}:{clean_key}"
        scoped_existing = data.get(scoped_key, {}) if isinstance(data.get(scoped_key), dict) else {}
        data[scoped_key] = {**scoped_existing, **overrides, "instance": instance_key}
    try:
        SPECIALISTS_OVERRIDE_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(SPECIALISTS_OVERRIDE_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    except Exception as e:
        print(f"[CONFIG] Warning saving specialist override: {e}")

def get_agent_override_model(agent_name: Optional[str], username: Optional[str] = None, eng_id: Optional[str] = None) -> Optional[str]:
    overrides = get_specialist_overrides()
    if not overrides:
        return None
    if agent_name:
        clean_name = agent_name.lower().strip()
        if username:
            scoped = overrides.get(f"{username.lower().strip()}:{clean_name}")
            if isinstance(scoped, dict) and scoped.get("model"):
                return str(scoped["model"]).strip()
        direct = overrides.get(clean_name)
        if isinstance(direct, dict) and direct.get("model"):
            return str(direct["model"]).strip()
    if eng_id:
        eng_clean = eng_id.lower().strip()
        if username:
            eng_scoped = overrides.get(f"{username.lower().strip()}:{eng_clean}")
            if isinstance(eng_scoped, dict) and eng_scoped.get("model"):
                return str(eng_scoped["model"]).strip()
        eng_direct = overrides.get(eng_clean)
        if isinstance(eng_direct, dict) and eng_direct.get("model"):
            return str(eng_direct["model"]).strip()
    return None

def normalize_agy_model_slug(raw_model: str) -> str:
    """Maps legacy/slug Agy model IDs to exact valid `agy` CLI model display names (BL-WAR-63)."""
    if not raw_model:
        return "Gemini Helium (Medium)"
    m_str = str(raw_model).strip()
    lower = m_str.lower()

    known_exact = {
        "gemini neon (high)": "Gemini Neon (High)",
        "gemini neon (xhigh)": "Gemini Neon (XHigh)",
        "gemini neon (medium)": "Gemini Neon (Medium)",
        "gemini neon (low)": "Gemini Neon (Low)",
        "gemini carbon (medium)": "Gemini Carbon (Medium)",
        "gemini carbon (high)": "Gemini Carbon (High)",
        "gemini carbon (low)": "Gemini Carbon (Low)",
        "gemini helium (high)": "Gemini Helium (High)",
        "gemini helium (xhigh)": "Gemini Helium (XHigh)",
        "gemini helium (medium)": "Gemini Helium (Medium)",
        "gemini helium (low)": "Gemini Helium (Low)",
        "gemini hydrogen (high)": "Gemini Hydrogen (High)",
        "gemini hydrogen (xhigh)": "Gemini Hydrogen (XHigh)",
        "gemini hydrogen (medium)": "Gemini Hydrogen (Medium)",
        "gemini hydrogen (low)": "Gemini Hydrogen (Low)",
        "orchestrator (neon)": "Orchestrator (Neon)",
        "orchestrator (carbon)": "Orchestrator (Carbon)",
        "claude opus 5.5 (low)": "Claude Opus 5.5 (Low)",
        "claude opus 5.5 (medium)": "Claude Opus 5.5 (Medium)",
        "claude opus 5.5 (high)": "Claude Opus 5.5 (High)",
        "claude sonnet 5.5 (low)": "Claude Sonnet 5.5 (Low)",
        "claude sonnet 5.5 (medium)": "Claude Sonnet 5.5 (Medium)",
        "claude sonnet 5.5 (high)": "Claude Sonnet 5.5 (High)",
    }
    if lower in known_exact:
        return known_exact[lower]

    tier = "Medium"
    if "xhigh" in lower:
        tier = "XHigh"
    elif "high" in lower:
        tier = "High"
    elif "low" in lower:
        tier = "Low"
    tier_no_xhigh = "High" if tier == "XHigh" else tier

    if "orchestrator" in lower:
        return "Orchestrator (Carbon)" if "carbon" in lower else "Orchestrator (Neon)"
    if "neon" in lower:
        return f"Gemini Neon ({tier})"
    if "carbon" in lower:
        return f"Gemini Carbon ({tier_no_xhigh})"
    if "helium" in lower or "3.8" in lower or "flash" in lower:
        return f"Gemini Helium ({tier})"
    if "hydrogen" in lower:
        return f"Gemini Hydrogen ({tier})"
    if "argon" in lower or "gemini-4" in lower:
        return f"Gemini Neon ({tier})"
    if "opus" in lower:
        return f"Claude Opus 5.5 ({tier_no_xhigh})"
    if "sonnet" in lower:
        return f"Claude Sonnet 5.5 ({tier_no_xhigh})"
    if "gpt-oss" in lower or "120b" in lower:
        return "Gemini Helium (Medium)"
    return m_str

_ENGINE_CATALOG_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}

ENGINE_MODEL_CATALOG_STATIC: Dict[str, List[Dict[str, str]]] = {
    "agy": [
        {"id": "Gemini Helium (Medium)", "label": "Gemini Helium (Medium) — Fast & Balanced", "provider": "Google DeepMind", "badge": "DEFAULT"},
        {"id": "Gemini Helium (High)", "label": "Gemini Helium (High) — Deep Thinking", "provider": "Google DeepMind", "badge": "REASONING"},
        {"id": "Gemini Helium (XHigh)", "label": "Gemini Helium (XHigh) — Max Reasoning", "provider": "Google DeepMind", "badge": "HEAVY"},
        {"id": "Gemini Helium (Low)", "label": "Gemini Helium (Low) — Ultra Low Latency", "provider": "Google DeepMind", "badge": "SPEED"},
        {"id": "Gemini Neon (Medium)", "label": "Gemini Neon (Medium) — Frontier Flagship", "provider": "Google DeepMind", "badge": "FRONTIER"},
        {"id": "Gemini Neon (High)", "label": "Gemini Neon (High) — Frontier Reasoning", "provider": "Google DeepMind", "badge": "FRONTIER"},
        {"id": "Gemini Neon (XHigh)", "label": "Gemini Neon (XHigh) — Max Frontier", "provider": "Google DeepMind", "badge": "HEAVY"},
        {"id": "Gemini Neon (Low)", "label": "Gemini Neon (Low) — Fast Frontier", "provider": "Google DeepMind", "badge": "FAST"},
        {"id": "Gemini Carbon (Medium)", "label": "Gemini Carbon (Medium)", "provider": "Google DeepMind", "badge": "BALANCED"},
        {"id": "Gemini Carbon (High)", "label": "Gemini Carbon (High)", "provider": "Google DeepMind", "badge": "REASONING"},
        {"id": "Gemini Carbon (Low)", "label": "Gemini Carbon (Low)", "provider": "Google DeepMind", "badge": "SPEED"},
        {"id": "Gemini Hydrogen (Medium)", "label": "Gemini Hydrogen (Medium)", "provider": "Google DeepMind", "badge": "FRONTIER"},
        {"id": "Gemini Hydrogen (High)", "label": "Gemini Hydrogen (High)", "provider": "Google DeepMind", "badge": "REASONING"},
        {"id": "Gemini Hydrogen (XHigh)", "label": "Gemini Hydrogen (XHigh)", "provider": "Google DeepMind", "badge": "HEAVY"},
        {"id": "Gemini Hydrogen (Low)", "label": "Gemini Hydrogen (Low)", "provider": "Google DeepMind", "badge": "FAST"},
        {"id": "Orchestrator (Neon)", "label": "Orchestrator (Neon)", "provider": "Google DeepMind", "badge": "ORCH"},
        {"id": "Orchestrator (Carbon)", "label": "Orchestrator (Carbon)", "provider": "Google DeepMind", "badge": "ORCH"},
        {"id": "Claude Sonnet 5.5 (Medium)", "label": "Claude Sonnet 5.5 (Medium via AGY)", "provider": "Anthropic (Vertex)", "badge": "CODING"},
        {"id": "Claude Sonnet 5.5 (High)", "label": "Claude Sonnet 5.5 (High via AGY)", "provider": "Anthropic (Vertex)", "badge": "REASONING"},
        {"id": "Claude Opus 5.5 (Medium)", "label": "Claude Opus 5.5 (Medium via AGY)", "provider": "Anthropic (Vertex)", "badge": "HEAVY"},
        {"id": "Claude Opus 5.5 (High)", "label": "Claude Opus 5.5 (High via AGY)", "provider": "Anthropic (Vertex)", "badge": "HEAVY"},
    ],
    "claude": [
        {"id": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5 — Primary Coding & Architecture", "provider": "Anthropic", "badge": "DEFAULT"},
        {"id": "sonnet", "label": "Claude Sonnet (Latest Alias)", "provider": "Anthropic", "badge": "ALIAS"},
        {"id": "opus", "label": "Claude Opus (Latest Frontier Alias)", "provider": "Anthropic", "badge": "FRONTIER"},
        {"id": "claude-opus-5-5", "label": "Claude Opus 5.5 — Deep Systems Architecture", "provider": "Anthropic", "badge": "HEAVY"},
        {"id": "claude-haiku-4-5-20251001", "label": "Claude Haiku 4.5 — High-Speed Lightweight", "provider": "Anthropic", "badge": "SPEED"},
    ],
    "opencode": [
        {"id": "opencode/deepseek-v4.1-flash-free", "label": "DeepSeek V4.1 Flash Free", "provider": "OpenCode", "badge": "DEFAULT"},
        {"id": "opencode/big-pickle", "label": "Big Pickle", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/flint-40b-free", "label": "Flint 40B Free", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/glm-5.3-flash-free", "label": "GLM - 5.3 - Flash Free", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/mimo-v2.6-flash-free", "label": "MiMo - V2.6 - Flash Free", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/nemotron-3-ultra-free", "label": "Nemotron 3 Ultra Free", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/nemotron-3.5-lightning-free", "label": "Nemotron 3.5 Lightning Free", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/nemotron-3.5-super-vl-free", "label": "Nemotron 3.5 Super VL Free", "provider": "OpenCode", "badge": "FREE"},
        {"id": "opencode/beam-free", "label": "Beam Free", "provider": "OpenCode", "badge": "FREE"},
    ],
    "codex": [
        {"id": "gpt-6-luna", "label": "GPT-6 Luna (ChatGPT Subscription Default)", "provider": "OpenAI", "badge": "DEFAULT"},
        {"id": "o3", "label": "OpenAI o3 — Deep Analytical Reasoning", "provider": "OpenAI", "badge": "REASONING"},
        {"id": "o4-mini", "label": "OpenAI o4-mini — Fast Reasoning", "provider": "OpenAI", "badge": "REASONING"},
        {"id": "gpt-4.1", "label": "GPT-4.1 — Long-Context Engineering", "provider": "OpenAI", "badge": "STABLE"},
        {"id": "gpt-4o", "label": "GPT-4o — Multimodal Versatile", "provider": "OpenAI", "badge": "STABLE"},
    ],
    "hermes": [
        {"id": "nvidia/nemotron-3-ultra-550b-a55b", "label": "NVIDIA Nemotron 3 Ultra 550B (Config Default)", "provider": "NVIDIA", "badge": "DEFAULT"},
        {"id": "deepseek-ai/deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash", "provider": "DeepSeek / NVIDIA", "badge": "FAST"},
        {"id": "nvidia/nemotron-3-super-120b-a12b", "label": "NVIDIA Nemotron 3 Super 120B", "provider": "NVIDIA", "badge": "BALANCED"},
        {"id": "abacus/gemini-3.8-flash", "label": "Gemini 3.8 Flash (Abacus)", "provider": "Abacus / Google", "badge": "FAST"},
        {"id": "abacus/claude-sonnet-5", "label": "Claude Sonnet 5 (Abacus)", "provider": "Abacus / Anthropic", "badge": "CODING"},
        {"id": "abacus/gpt-5.4", "label": "GPT-5.4 (Abacus)", "provider": "Abacus / OpenAI", "badge": "FRONTIER"},
        {"id": "abacus/qwen3.8-max", "label": "Qwen 3.8 Max (Abacus)", "provider": "Abacus / Qwen", "badge": "CODING"},
        {"id": "openrouter/auto", "label": "OpenRouter Auto Router", "provider": "OpenRouter", "badge": "AUTO"},
        {"id": "poolside/laguna-s-2.1:free", "label": "Poolside Laguna S 2.1 (Free)", "provider": "OpenRouter / Poolside", "badge": "FREE"},
    ]
}

def get_engine_models_catalog(force_refresh: bool = False) -> Dict[str, Any]:
    now = time.time()
    if not force_refresh and _ENGINE_CATALOG_CACHE["data"] and (now - _ENGINE_CATALOG_CACHE["ts"] < 180):
        return _ENGINE_CATALOG_CACHE["data"]

    from concurrent.futures import ThreadPoolExecutor

    def _fetch_agy_live() -> List[Dict[str, str]]:
        agy_user, agy_bin_str = find_engine_owner_and_binary("agy")
        if not agy_bin_str or not safe_path_exists(agy_bin_str):
            return []
        try:
            cmd = (
                ["su", "-", agy_user, "-c", f"{agy_bin_str} models"]
                if (os.geteuid() == 0 and agy_user and agy_user != "root")
                else [agy_bin_str, "models"]
            )
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=12)
            if res.returncode != 0 or not res.stdout:
                return []
            found: List[Dict[str, str]] = []
            for raw_line in res.stdout.splitlines():
                line = re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', raw_line.split('\r')[-1]).strip()
                if not line:
                    continue
                m = re.match(r'^([a-z0-9][a-z0-9.\-_]+)(?:\t|\s{2,})(.+?)(?:\s+\*)?$', line)
                if m:
                    slug, label_str = m.group(1).strip(), m.group(2).strip()
                    if slug != "auto":
                        found.append({
                            "id": slug,
                            "label": label_str,
                            "provider": "Google DeepMind / AGY" if "gemini" in slug else ("Anthropic via AGY" if "claude" in slug else "AGY Runtime"),
                            "endpoint": "agy models",
                            "source": "live",
                            "badge": "FRONTIER" if ("neon" in slug or "argon" in slug) else "LIVE"
                        })
            return found
        except Exception:
            return []

    def _fetch_opencode_live() -> List[Dict[str, str]]:
        oc_user, oc_bin_str = find_engine_owner_and_binary("opencode")
        if not oc_bin_str or not safe_path_exists(oc_bin_str):
            return []
        try:
            cmd = (
                ["su", "-", oc_user, "-c", f"{oc_bin_str} models"]
                if (os.geteuid() == 0 and oc_user and oc_user != "root")
                else [oc_bin_str, "models"]
            )
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=12)
            if res.returncode != 0 or not res.stdout:
                return []
            found: List[Dict[str, str]] = []
            for raw_line in res.stdout.splitlines():
                slug = raw_line.strip()
                if not slug or "/" not in slug:
                    continue
                if slug.startswith(("opencode/", "abacus/")):
                    prov, short_name = slug.split("/", 1)
                    found.append({
                        "id": slug,
                        "label": short_name,
                        "provider": "OpenCode" if prov == "opencode" else "Abacus",
                        "endpoint": "opencode models",
                        "source": "live",
                        "badge": "FREE" if slug.endswith("-free") else "LIVE"
                    })
            return found
        except Exception:
            return []

    def _fetch_codex_live() -> List[Dict[str, str]]:
        found: List[Dict[str, str]] = []
        seen: set = set()
        active_slug = ""
        _, codex_user_home = find_engine_config_home("codex")
        if not codex_user_home:
            return []
        cfg_toml = codex_user_home / ".codex" / "config.toml"
        if safe_path_exists(cfg_toml):
            try:
                txt = cfg_toml.read_text(encoding="utf-8", errors="ignore")
                m_act = re.search(r'^\s*model\s*=\s*"([^"]+)"', txt, re.M)
                if m_act:
                    active_slug = m_act.group(1).strip()
            except Exception:
                pass
        cache_file = codex_user_home / ".codex" / "models_cache.json"
        if safe_path_exists(cache_file):
            try:
                data = json.loads(cache_file.read_text(encoding="utf-8", errors="ignore"))
                models = data.get("models", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])
                for m in models:
                    if not isinstance(m, dict):
                        continue
                    slug = str(m.get("slug") or m.get("id") or "").strip()
                    vis = str(m.get("visibility") or "list").lower()
                    if not slug or (vis == "hide" and slug != active_slug):
                        continue
                    if slug.lower() in seen:
                        continue
                    seen.add(slug.lower())
                    label = str(m.get("display_name") or m.get("name") or slug).strip()
                    found.append({
                        "id": slug,
                        "label": label,
                        "provider": "OpenAI / Codex",
                        "endpoint": "codex models_cache.json",
                        "source": "live",
                        "badge": "ACTIVE" if slug == active_slug else "LIVE"
                    })
            except Exception:
                pass
        if active_slug and active_slug.lower() not in seen:
            found.insert(0, {
                "id": active_slug,
                "label": active_slug,
                "provider": "OpenAI / Codex",
                "endpoint": "codex config.toml",
                "source": "live",
                "badge": "ACTIVE"
            })
        return found

    def _fetch_claude_live() -> List[Dict[str, str]]:
        found: List[Dict[str, str]] = []
        seen: set = set()
        _, claude_user_home = find_engine_config_home("claude")
        claude_json = (claude_user_home / ".claude.json") if claude_user_home else None
        if claude_json and safe_path_exists(claude_json):
            try:
                data = json.loads(claude_json.read_text(encoding="utf-8", errors="ignore"))
                for item in data.get("additionalModelOptionsCache") or []:
                    if not isinstance(item, dict):
                        continue
                    val = str(item.get("value") or "").strip()
                    if not val or val.lower() in seen:
                        continue
                    seen.add(val.lower())
                    lbl = str(item.get("label") or val).strip()
                    desc = str(item.get("description") or "").strip()
                    found.append({
                        "id": val,
                        "label": f"{lbl} — {desc}" if desc else lbl,
                        "provider": "Anthropic / Claude CLI",
                        "endpoint": "claude.json",
                        "source": "live",
                        "badge": "LIVE"
                    })
                for k in (data.get("additionalModelCostsCache") or {}).keys():
                    val = str(k).strip()
                    if val and val.lower() not in seen:
                        seen.add(val.lower())
                        found.append({
                            "id": val,
                            "label": val,
                            "provider": "Anthropic / Claude CLI",
                            "endpoint": "claude.json",
                            "source": "live",
                            "badge": "LIVE"
                        })
            except Exception:
                pass
        for item in ENGINE_MODEL_CATALOG_STATIC.get("claude", []):
            mid = str(item.get("id") or "").strip()
            if mid and mid.lower() not in seen:
                seen.add(mid.lower())
                entry = dict(item)
                entry.setdefault("endpoint", "claude-cli")
                entry.setdefault("source", "live")
                found.append(entry)
        return found

    def _fetch_hermes_live() -> List[Dict[str, str]]:
        import yaml
        found: List[Dict[str, str]] = []
        seen: set = set()
        hermes_home = resolve_hermes_home_dir()
        cfg_file = hermes_home / "config.yaml"
        cache_file = hermes_home / "provider_models_cache.json"

        provider_urls: Dict[str, str] = {}
        active_default = ""
        if safe_path_exists(cfg_file):
            try:
                cfg = yaml.safe_load(cfg_file.read_text(encoding="utf-8", errors="ignore")) or {}
                for p_name, p_val in (cfg.get("providers") or {}).items():
                    if isinstance(p_val, dict) and p_val.get("base_url"):
                        provider_urls[str(p_name).strip().lower()] = str(p_val["base_url"]).strip()

                m_sec = cfg.get("model")
                if isinstance(m_sec, dict) and m_sec.get("default"):
                    active_default = str(m_sec["default"]).strip()
                    act_prov = str(m_sec.get("provider") or "nvidia").strip().lower()
                    act_url = str(m_sec.get("base_url") or provider_urls.get(act_prov, "")).strip()
                    full_id = active_default if ("/" in active_default and active_default.split("/")[0] == act_prov) or act_prov == "nvidia" else f"{act_prov}/{active_default}"
                    seen.add(full_id.lower())
                    found.append({
                        "id": full_id,
                        "label": active_default,
                        "provider": f"Hermes / {act_prov.upper()}",
                        "endpoint": act_url or act_prov,
                        "source": "live",
                        "badge": "ACTIVE"
                    })

                for ag in cfg.get("agents") or []:
                    if not isinstance(ag, dict) or not ag.get("model"):
                        continue
                    m_id = str(ag["model"]).strip()
                    if m_id.lower() in seen:
                        continue
                    seen.add(m_id.lower())
                    prov = m_id.split("/")[0].lower() if "/" in m_id else "hermes"
                    found.append({
                        "id": m_id,
                        "label": f"{m_id} ({ag.get('name', 'Agent')})",
                        "provider": f"Hermes / {prov.upper()}",
                        "endpoint": provider_urls.get(prov, prov),
                        "source": "live",
                        "badge": "CONFIG"
                    })

                for fb in cfg.get("fallback_providers") or []:
                    if not isinstance(fb, dict) or not fb.get("model"):
                        continue
                    prov = str(fb.get("provider") or "").strip().lower()
                    raw_m = str(fb["model"]).strip()
                    full_id = raw_m if (not prov or prov == "nvidia" or raw_m.startswith(f"{prov}/")) else f"{prov}/{raw_m}"
                    if full_id.lower() in seen:
                        continue
                    seen.add(full_id.lower())
                    found.append({
                        "id": full_id,
                        "label": raw_m,
                        "provider": f"Hermes / {prov.upper() or 'FALLBACK'}",
                        "endpoint": str(fb.get("base_url") or provider_urls.get(prov, prov)),
                        "source": "live",
                        "badge": "FALLBACK"
                    })
            except Exception:
                pass

        if safe_path_exists(cache_file):
            try:
                cdata = json.loads(cache_file.read_text(encoding="utf-8", errors="ignore"))
                if isinstance(cdata, dict):
                    # Map cache keys cleanly to configured provider names
                    key_order = [
                        ("nvidia", "nvidia", "integrate.api.nvidia.com", 25),
                        ("custom:https://routellm.abacus.ai/v1", "abacus", "routellm.abacus.ai", 30),
                        ("custom:https://api.groq.com/openai/v1", "groq", "api.groq.com", 15),
                        ("openrouter", "openrouter", "openrouter.ai", 25),
                        ("opencode-free", "opencode-free", "opencode-free", 10),
                    ]
                    for prefix, prov_name, host_label, cap in key_order:
                        matched_keys = [k for k in cdata.keys() if k == prefix or k.startswith(prefix)]
                        count = 0
                        for ck in matched_keys:
                            entry_obj = cdata.get(ck)
                            m_list = entry_obj.get("models", []) if isinstance(entry_obj, dict) else (entry_obj if isinstance(entry_obj, list) else [])
                            for m in m_list:
                                if count >= cap:
                                    break
                                raw_id = str(m.get("id") if isinstance(m, dict) else m).strip()
                                if not raw_id:
                                    continue
                                full_id = raw_id if (prov_name in ("nvidia", "opencode-free") or raw_id.startswith(f"{prov_name}/")) else f"{prov_name}/{raw_id}"
                                if full_id.lower() in seen:
                                    continue
                                seen.add(full_id.lower())
                                found.append({
                                    "id": full_id,
                                    "label": raw_id,
                                    "provider": f"Hermes / {prov_name.upper()}",
                                    "endpoint": provider_urls.get(prov_name, host_label),
                                    "source": "live",
                                    "badge": "FREE" if "free" in raw_id.lower() or prov_name == "opencode-free" else "LIVE"
                                })
                                count += 1
            except Exception:
                pass
        return found

    with ThreadPoolExecutor(max_workers=5) as pool:
        fut_agy = pool.submit(_fetch_agy_live)
        fut_oc = pool.submit(_fetch_opencode_live)
        fut_codex = pool.submit(_fetch_codex_live)
        fut_claude = pool.submit(_fetch_claude_live)
        fut_hermes = pool.submit(_fetch_hermes_live)

        live_map = {
            "agy": fut_agy.result(),
            "opencode": fut_oc.result(),
            "codex": fut_codex.result(),
            "claude": fut_claude.result(),
            "hermes": fut_hermes.result(),
        }

    catalog: Dict[str, List[Dict[str, str]]] = {}
    sources: Dict[str, Dict[str, Any]] = {}
    for eng, static_items in ENGINE_MODEL_CATALOG_STATIC.items():
        live_items = live_map.get(eng) or []
        if live_items:
            catalog[eng] = list(live_items)
            sources[eng] = {"mode": "live", "count": len(live_items)}
        else:
            catalog[eng] = [dict(x, source="static") for x in static_items]
            sources[eng] = {"mode": "static", "count": len(static_items)}

    # Merge persisted user-entered custom models per engine
    custom_models = get_custom_models()
    for eng_key, custom_items in custom_models.items():
        if not isinstance(custom_items, list):
            continue
        target_list = catalog.setdefault(eng_key, [])
        seen_ids = {str(m.get("id", "")).lower() for m in target_list}
        for cm in custom_items:
            if not isinstance(cm, dict) or not cm.get("id"):
                continue
            cm_id = str(cm["id"]).strip()
            if cm_id.lower() not in seen_ids:
                target_list.append({
                    "id": cm_id,
                    "label": cm.get("label") or cm_id,
                    "provider": cm.get("provider") or "Custom",
                    "endpoint": "custom",
                    "source": "custom",
                    "badge": cm.get("badge") or "CUSTOM"
                })
                seen_ids.add(cm_id.lower())

    result = {
        "engines": catalog,
        "defaults": {k: v["default_model"] for k, v in ENGINE_DEFAULTS.items()},
        "sources": sources,
        "cached_at": int(now)
    }
    _ENGINE_CATALOG_CACHE["ts"] = now
    _ENGINE_CATALOG_CACHE["data"] = result
    return result

def get_engine_active_model(eng_id: str, username: str, agent_name: Optional[str] = None) -> str:
    # 1. Check specialist / agent overrides first
    override_model = get_agent_override_model(agent_name, username=username, eng_id=eng_id)
    if override_model:
        if eng_id == "agy":
            return normalize_agy_model_slug(override_model)
        return override_model

    user_home = Path(f"/home/{username}")
    if eng_id == "claude":
        cfg_path = user_home / ".claude.json"
        if cfg_path.exists():
            try:
                with open(cfg_path, "r") as f:
                    data = json.load(f)
                    ws_key = f"/home/{username}"
                    last_usage = data.get("projects", {}).get(ws_key, {}).get("lastModelUsage", {})
                    if last_usage:
                        last_m = list(last_usage.keys())[-1]
                        if not any(k in last_m for k in ("claude-3", "sonnet-3", "haiku-3")):
                            return last_m
            except Exception:
                pass
        return ENGINE_DEFAULTS.get("claude", {}).get("default_model", "claude-sonnet-5-5")

    elif eng_id == "agy":
        cfg_path = user_home / ".gemini/antigravity-cli/settings.json"
        if cfg_path.exists():
            try:
                with open(cfg_path, "r") as f:
                    data = json.load(f)
                    m = data.get("model")
                    if m:
                        return normalize_agy_model_slug(str(m))
            except Exception:
                pass
        return ENGINE_DEFAULTS.get("agy", {}).get("default_model", "Gemini Helium (Medium)")

    elif eng_id == "opencode":
        return ENGINE_DEFAULTS.get("opencode", {}).get("default_model", "opencode/mimo-v2.6-flash-free")

    elif eng_id == "codex":
        return ENGINE_DEFAULTS.get("codex", {}).get("default_model", "gpt-6-luna")

    else:  # hermes
        # Check user's specific agent definition in home config.yaml first
        inst_cfg = user_home / "config.yaml"
        try:
            if inst_cfg.exists() and agent_name:
                with open(inst_cfg, "r") as f:
                    cfg = yaml.safe_load(f) or {}
                    for a in cfg.get("agents", []):
                        if a.get("name", "").lower() == agent_name.lower() and a.get("model"):
                            return a["model"].strip()
        except Exception:
            pass

        # Then check user's .hermes/config.yaml
        cfg_path = user_home / ".hermes/config.yaml"
        try:
            if cfg_path.exists():
                with open(cfg_path, "r") as f:
                    cfg = yaml.safe_load(f) or {}
                    if agent_name:
                        for a in cfg.get("agents", []):
                            if a.get("name", "").lower() == agent_name.lower() and a.get("model"):
                                return a["model"].strip()
                    m = cfg.get("model", {}).get("default") or cfg.get("default_model")
                    if m:
                        return m
        except Exception:
            pass
        return ENGINE_DEFAULTS.get("hermes", {}).get("default_model", "nvidia/nemotron-3-ultra-550b-a55b")

def resolve_fleet_primary_engine(username: str) -> Tuple[str, str, str]:
    """
    Returns (engine_id, color, theme) for the fleet based on runtime detection:
    1. First priority: any daemon actively running for this user
    2. Second priority: any installed/configured engine
    3. Fallback: ('hermes', '#10b981', 'custom')
    """
    engines = detect_user_engines(username)
    # Check for active running daemons
    for eng_id in ["agy", "claude", "opencode", "codex", "hermes"]:
        if engines.get(eng_id, {}).get("daemon_running"):
            meta = ENGINE_DEFAULTS.get(eng_id, {"color": "#10b981", "theme": "custom"})
            return eng_id, meta["color"], meta["theme"]
    # Check for installed engines
    for eng_id in ["agy", "claude", "opencode", "codex", "hermes"]:
        if engines.get(eng_id, {}).get("installed"):
            meta = ENGINE_DEFAULTS.get(eng_id, {"color": "#10b981", "theme": "custom"})
            return eng_id, meta["color"], meta["theme"]
    return "hermes", "#10b981", "custom"

def discover_instances() -> Dict[str, Dict[str, Any]]:
    """
    BL-SYS-24: Autonomous Dynamic Linux User & Fleet Instance Discovery.
    Discovers configured fleets and any Linux system users with UID >= 1000
    who have an active AI daemon, a .hermes folder, a local CLI binary, or an agent workspace.
    Falls back to the current running OS user on single-user fresh installs.
    """
    instances: Dict[str, Dict[str, Any]] = {}
    profiles_cfg = load_fleet_profiles()
    fleet_meta: Dict[str, Any] = profiles_cfg.get("fleets") if isinstance(profiles_cfg.get("fleets"), dict) else {}
    env_fleets_raw = get_env_value("NEXUSDESK_FLEETS", "")
    env_fleets = [x.strip() for x in env_fleets_raw.split(",") if x.strip()]

    def _register_user_fleet(uname: str, home_dir: Path, custom_meta: Optional[Dict[str, Any]] = None):
        has_hermes = safe_path_exists(home_dir / ".hermes")
        has_workspace = safe_path_exists(home_dir / "workspace")
        engines = detect_user_engines(uname)
        has_running_engine = any(e.get("daemon_running") for e in engines.values())
        engine_id, color, _ = resolve_fleet_primary_engine(uname)
        ws_path = home_dir / "workspace" if has_workspace else home_dir
        meta = custom_meta if isinstance(custom_meta, dict) else {}
        instances[uname] = {
            "user": uname,
            "home": Path(meta["home"]) if meta.get("home") else (home_dir / ".hermes" if has_hermes else home_dir),
            "workspace": Path(meta["workspace"]) if meta.get("workspace") else ws_path,
            "label": meta.get("label") or uname.capitalize(),
            "badge": meta.get("badge") or (engine_id.upper() if has_running_engine else "FLEET"),
            "color": meta.get("color") or ("cyan" if engine_id == "codex" else ("emerald" if color == "#10b981" else "indigo")),
        }

    for fk in list(fleet_meta.keys()) + [u for u in env_fleets if u not in fleet_meta]:
        hdir = get_user_home_dir(fk)
        if safe_path_exists(hdir):
            _register_user_fleet(fk, hdir, custom_meta=fleet_meta.get(fk))

    try:
        for entry in pwd.getpwall():
            uname = entry.pw_name
            if entry.pw_uid < 1000 or uname == "nobody" or uname in instances:
                continue
            home_dir = Path(entry.pw_dir)
            if not home_dir.is_dir():
                continue

            has_hermes = safe_path_exists(home_dir / ".hermes")
            has_workspace = safe_path_exists(home_dir / "workspace")
            engines = detect_user_engines(uname)
            has_running_engine = any(e.get("daemon_running") for e in engines.values())
            has_configured_engine = any(e.get("config_found") for e in engines.values())
            has_local_non_hermes_cli = any(
                safe_path_exists(bp)
                for eng_id in ("agy", "claude", "opencode", "codex")
                for bp in _engine_user_binary_candidates(eng_id, home_dir)
            )

            if has_hermes or has_workspace or has_running_engine or has_configured_engine or has_local_non_hermes_cli:
                _register_user_fleet(uname, home_dir, custom_meta=fleet_meta.get(uname))
    except Exception as e:
        print(f"[DISCOVERY] Warning during dynamic user scan: {e}")

    if not instances:
        cur_u = get_current_os_user()
        cur_h = get_user_home_dir(cur_u)
        instances[cur_u] = {
            "user": cur_u,
            "home": cur_h / ".hermes",
            "workspace": BASE_DIR,
            "label": "Default Fleet",
            "badge": "LOCAL",
            "color": "emerald",
        }

    return instances

def get_default_instance_key(all_instances: Optional[Dict[str, Dict[str, Any]]] = None) -> str:
    """Auto-detect the primary/default fleet instance key for this host."""
    if all_instances is None:
        all_instances = discover_instances()
    env_default = get_env_value("NEXUSDESK_DEFAULT_INSTANCE", "")
    if env_default and env_default in all_instances:
        return env_default
    profiles = load_fleet_profiles()
    prof_default = str(profiles.get("default_instance") or "").strip()
    if prof_default and prof_default in all_instances:
        return prof_default
    for k, inst in all_instances.items():
        if safe_path_exists(Path(inst["home"]) / "config.yaml"):
            return k
    if all_instances:
        return next(iter(all_instances.keys()))
    return get_current_os_user()


def get_instance_user_context(inst_key: Optional[str] = None, all_instances: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Any]:
    if all_instances is None:
        all_instances = discover_instances()
    if not inst_key or inst_key not in all_instances:
        inst_key = get_default_instance_key(all_instances)
    inst = all_instances[inst_key]
    user = inst["user"]
    try:
        pw = pwd.getpwnam(user)
        uid = pw.pw_uid
        gid = pw.pw_gid
    except KeyError:
        uid, gid = os.getuid(), os.getgid()

    xdg_runtime = f"/run/user/{uid}" if Path(f"/run/user/{uid}").exists() else "/tmp"

    return {
        "key": inst_key,
        "user": user,
        "uid": uid,
        "gid": gid,
        "xdg_runtime": xdg_runtime,
        "home": Path(inst["home"]),
        "workspace": Path(inst["workspace"]),
        "label": inst.get("label", user),
        "badge": inst.get("badge", "FLEET"),
        "color": inst.get("color", "emerald")
    }


def resolve_instance_key(request: Optional[Request] = None, inst_param: Optional[str] = None) -> str:
    if inst_param and str(inst_param).strip():
        return str(inst_param).strip()
    if request:
        hdr = request.headers.get("X-NexusDesk-Instance")
        if hdr and hdr.strip():
            return hdr.strip()
        qp = request.query_params.get("instance")
        if qp and qp.strip():
            return qp.strip()
    return get_default_instance_key()


def set_instance_perms(path: Path, inst_key: Optional[str] = None):
    ctx = get_instance_user_context(inst_key)
    try:
        shutil.chown(path, user=ctx["user"], group=ctx["user"])
        os.chmod(path, 0o775 if path.is_dir() else 0o664)
    except Exception:
        pass

def backup_file(file_path: Path):
    if file_path.exists():
        backup_path = file_path.with_name(f"{file_path.name}.bak.{int(time.time())}")
        try:
            shutil.copy2(file_path, backup_path)
        except Exception:
            pass

# Unified agent themes, palettes and voices (BL-TTS-15 Personalized Profiles)
AGENT_PALETTE: Dict[str, Dict[str, Any]] = {
    "solaris": {"color": "#10b981", "theme": "emerald", "voice": {"voiceName": "en-US-EricNeural", "pitch": 1.0, "rate": 1.0, "gender": "male"}},
    "scribe": {"color": "#3b82f6", "theme": "blue", "voice": {"voiceName": "en-US-JennyNeural", "pitch": 1.05, "rate": 1.0, "gender": "female"}},
    "pylon": {"color": "#ef4444", "theme": "red", "voice": {"voiceName": "en-GB-RyanNeural", "pitch": 0.9, "rate": 0.95, "gender": "male"}},
    "lore": {"color": "#8b5cf6", "theme": "purple", "voice": {"voiceName": "en-GB-SoniaNeural", "pitch": 0.95, "rate": 0.95, "gender": "female"}},
    "chroma": {"color": "#ec4899", "theme": "pink", "voice": {"voiceName": "en-US-AnaNeural", "pitch": 1.1, "rate": 1.05, "gender": "female"}},
    "chorusius": {"color": "#14b8a6", "theme": "teal", "voice": {"voiceName": "en-US-BrianNeural", "pitch": 1.0, "rate": 1.0, "gender": "male"}},
    "claude": {"color": "#f59e0b", "theme": "amber", "voice": {"voiceName": "en-US-ChristopherNeural", "pitch": 1.0, "rate": 1.0, "gender": "male"}},
    "agy": {"color": "#0284c7", "theme": "sky", "voice": {"voiceName": "en-US-AriaNeural", "pitch": 1.0, "rate": 1.05, "gender": "female"}},
    "opencode": {"color": "#a855f7", "theme": "violet", "voice": {"voiceName": "en-US-SteffanNeural", "pitch": 0.95, "rate": 1.0, "gender": "male"}},
    "codex": {"color": "#06b6d4", "theme": "cyan", "voice": {"voiceName": "en-US-GuyNeural", "pitch": 0.95, "rate": 1.0, "gender": "male"}},
    "desktop": {"color": "#eab308", "theme": "yellow", "voice": {"voiceName": "en-US-RogerNeural", "pitch": 0.95, "rate": 1.0, "gender": "male"}},
}

# Shared WebSocket connection list & Event broadcaster
connected_websockets: List[WebSocket] = []
chat_history: Dict[str, List[Dict[str, Any]]] = {}

async def broadcast_event(event_type: str, data: Dict[str, Any]):
    message = json.dumps({"type": event_type, "data": data, "timestamp": time.time()})
    disconnected = []
    for ws in connected_websockets:
        try:
            await ws.send_text(message)
        except Exception:
            disconnected.append(ws)
    for ws in disconnected:
        if ws in connected_websockets:
            connected_websockets.remove(ws)

    # BL-SYS-01 & BL-EVO-19: escalate selected events to the operator's outbound gateways (Telegram/WhatsApp/Email/Webhook)
    if event_type in ("war_room_user_mentioned", "war_room_task_failed", "war_room_task_completed"):
        try:
            import asyncio
            from services.gateways import escalate_event
            asyncio.get_running_loop().create_task(escalate_event(event_type, data, len(connected_websockets)))
        except Exception:
            pass


VALID_SCRATCH_PRUNE_MODES = ("accessed", "modified")


def normalize_scratch_prune_mode(mode: Optional[str], strict: bool = False) -> str:
    """Normalizes scratch auto-prune timestamp basis ('accessed' vs 'modified')."""
    val = str(mode or "accessed").strip().lower()
    if val in VALID_SCRATCH_PRUNE_MODES:
        return val
    if strict:
        raise ValueError("scratch_prune_mode must be 'accessed' or 'modified'")
    return "accessed"


def resolve_prune_reference_ts(st: os.stat_result, prune_mode: str = "accessed") -> float:
    """Returns the timestamp used to evaluate file staleness for scratch pruning."""
    if normalize_scratch_prune_mode(prune_mode) == "modified":
        return float(st.st_mtime)
    return float(max(st.st_atime, st.st_mtime))


def touch_file_atime_preserve_mtime(target: Path) -> None:
    """Updates file access time (atime) without altering modification time (mtime)."""
    try:
        st = target.stat()
        os.utime(target, (time.time(), st.st_mtime))
    except Exception:
        pass
