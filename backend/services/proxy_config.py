"""
Outbound & Residential Proxy Pool + Load Balancing Service (BL-SYS-12).

Stores named proxy profiles (HTTP / HTTPS / SOCKS5H / WS / WSS) in
`backend/data/proxy_config.json` (mode 0600), masks credentials on read,
supports 4 load-balancing strategies (`failover`, `round_robin`, `weighted`,
`sticky_room`) + per-War-Room overrides, and injects zero-bloat local
environment variables for CLI agents without leaking secrets to LLM prompts.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urlparse

from core.config import BASE_DIR

PROXY_CONFIG_FILE = BASE_DIR / "backend" / "data" / "proxy_config.json"

VALID_PROTOCOLS = ("http", "https", "socks5h", "ws", "wss")
VALID_MODES = ("on_demand", "global")
VALID_STRATEGIES = ("failover", "round_robin", "weighted", "sticky_room")
VALID_SESSION_MODES = ("rotating", "sticky")

DEFAULT_NO_PROXY = "127.0.0.1,localhost,::1,100.64.0.0/10,10.0.0.0/8,192.168.0.0/16,172.16.0.0/12"
LLM_API_BYPASS_DOMAINS = (
    "api.openai.com,api.anthropic.com,generativelanguage.googleapis.com,"
    "openrouter.ai,api.groq.com,integrate.api.nvidia.com,api.deepseek.com,"
    "routellm.abacus.ai,api.abacus.ai,opencode.ai,api.x.ai,api.mistral.ai"
)

_STATE_LOCK = threading.Lock()
_RR_COUNTER = 0
_WEIGHTED_COUNTS: Dict[str, int] = {}
_PROFILE_HEALTH: Dict[str, Dict[str, Any]] = {}


def _default_config() -> Dict[str, Any]:
    return {
        "enabled": False,
        "mode": "on_demand",
        "strategy": "failover",
        "no_proxy": DEFAULT_NO_PROXY,
        "bypass_llm_apis": True,
        "proxy_domains": "",
        "profiles": [],
        "updated_at": "",
    }


def _sanitize_profile(raw: Dict[str, Any], existing_password: str = "") -> Dict[str, Any]:
    pid = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(raw.get("id") or "").strip()).strip("_")
    if not pid:
        pid = f"px_{secrets.token_hex(4)}"
    name = str(raw.get("name") or pid).strip()[:64] or pid
    proto = str(raw.get("protocol") or "http").strip().lower()
    if proto == "socks5":
        proto = "socks5h"
    if proto not in VALID_PROTOCOLS:
        proto = "http"

    endpoint = str(raw.get("endpoint") or "").strip()
    # Strip accidental scheme prefix for non-WS endpoints if user pasted full URL
    if proto in ("http", "https", "socks5h") and "://" in endpoint:
        parsed = urlparse(endpoint)
        if parsed.hostname:
            endpoint = f"{parsed.hostname}:{parsed.port}" if parsed.port else parsed.hostname
    elif proto in ("ws", "wss") and endpoint and "://" not in endpoint:
        endpoint = f"{proto}://{endpoint}"

    username = str(raw.get("username") or "").strip()
    pw_in = raw.get("password")
    if pw_in is None or str(pw_in) == "":
        password = existing_password
    else:
        password = str(pw_in)

    country = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw.get("country") or "").strip()).upper()[:8]
    session_mode = str(raw.get("session_mode") or "rotating").strip().lower()
    if session_mode not in VALID_SESSION_MODES:
        session_mode = "rotating"

    try:
        weight = max(1, min(100, int(raw.get("weight", 50))))
    except Exception:
        weight = 50
    try:
        priority = max(1, min(99, int(raw.get("priority", 1))))
    except Exception:
        priority = 1

    return {
        "id": pid,
        "name": name,
        "enabled": bool(raw.get("enabled", True)),
        "protocol": proto,
        "endpoint": endpoint,
        "username": username,
        "password": password,
        "country": country,
        "session_mode": session_mode,
        "weight": weight,
        "priority": priority,
        "insecure": bool(raw.get("insecure", False)),
    }


def load_proxy_config(include_secrets: bool = False) -> Dict[str, Any]:
    cfg = _default_config()
    if PROXY_CONFIG_FILE.exists():
        try:
            raw = json.loads(PROXY_CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                cfg["enabled"] = bool(raw.get("enabled", False))
                mode = str(raw.get("mode") or "on_demand").strip().lower()
                cfg["mode"] = mode if mode in VALID_MODES else "on_demand"
                strat = str(raw.get("strategy") or "failover").strip().lower()
                cfg["strategy"] = strat if strat in VALID_STRATEGIES else "failover"
                cfg["no_proxy"] = str(raw.get("no_proxy") if raw.get("no_proxy") is not None else DEFAULT_NO_PROXY).strip()
                cfg["bypass_llm_apis"] = bool(raw.get("bypass_llm_apis", True))
                cfg["proxy_domains"] = str(raw.get("proxy_domains") or "").strip()
                cfg["updated_at"] = str(raw.get("updated_at") or "")
                profs = []
                for p in (raw.get("profiles") or []):
                    if isinstance(p, dict):
                        profs.append(_sanitize_profile(p, existing_password=str(p.get("password") or "")))
                cfg["profiles"] = profs
        except Exception as e:
            print(f"[PROXY_CFG] Warning reading {PROXY_CONFIG_FILE}: {e}")

    now = time.time()
    out_profiles = []
    with _STATE_LOCK:
        for p in cfg["profiles"]:
            item = dict(p)
            has_pw = bool(item.get("password"))
            if not include_secrets:
                item.pop("password", None)
                item["has_password"] = has_pw
            h = _PROFILE_HEALTH.get(item["id"], {})
            cd = float(h.get("cooldown_until", 0) or 0)
            item["healthy"] = now >= cd
            item["cooldown_remaining_sec"] = max(0, int(cd - now)) if cd > now else 0
            item["last_latency_ms"] = h.get("last_latency_ms")
            item["last_exit_ip"] = h.get("last_exit_ip")
            item["requests"] = int(h.get("requests", 0) or 0)
            item["errors"] = int(h.get("errors", 0) or 0)
            item["last_used_at"] = h.get("last_used_at") or ""
            out_profiles.append(item)
    cfg["profiles"] = out_profiles
    return cfg


def save_proxy_config(payload: Dict[str, Any]) -> Dict[str, Any]:
    existing = load_proxy_config(include_secrets=True)
    existing_pw_by_id = {p["id"]: p.get("password", "") for p in existing.get("profiles", [])}

    mode = str(payload.get("mode") or existing.get("mode") or "on_demand").strip().lower()
    if mode not in VALID_MODES:
        mode = "on_demand"
    strategy = str(payload.get("strategy") or existing.get("strategy") or "failover").strip().lower()
    if strategy not in VALID_STRATEGIES:
        strategy = "failover"

    clean_profiles = []
    seen_ids = set()
    for raw_p in (payload.get("profiles") or []):
        if not isinstance(raw_p, dict):
            continue
        raw_id = str(raw_p.get("id") or "").strip()
        prev_pw = existing_pw_by_id.get(raw_id, "")
        if raw_p.get("clear_password"):
            prev_pw = ""
        prof = _sanitize_profile(raw_p, existing_password=prev_pw)
        if not prof["endpoint"]:
            continue
        if prof["id"] in seen_ids:
            prof["id"] = f"{prof['id']}_{secrets.token_hex(2)}"
        seen_ids.add(prof["id"])
        clean_profiles.append(prof)

    to_save = {
        "enabled": bool(payload.get("enabled", existing.get("enabled", False))),
        "mode": mode,
        "strategy": strategy,
        "no_proxy": str(payload.get("no_proxy") if payload.get("no_proxy") is not None else existing.get("no_proxy", DEFAULT_NO_PROXY)).strip(),
        "bypass_llm_apis": bool(payload.get("bypass_llm_apis", existing.get("bypass_llm_apis", True))),
        "proxy_domains": str(payload.get("proxy_domains") if payload.get("proxy_domains") is not None else existing.get("proxy_domains", "")).strip(),
        "profiles": clean_profiles,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

    PROXY_CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    PROXY_CONFIG_FILE.write_text(json.dumps(to_save, indent=2), encoding="utf-8")
    try:
        os.chmod(PROXY_CONFIG_FILE, 0o600)
    except Exception:
        pass
    return load_proxy_config(include_secrets=False)


def mark_profile_unhealthy(profile_id: str, ttl_seconds: int = 60) -> None:
    if not profile_id:
        return
    with _STATE_LOCK:
        entry = _PROFILE_HEALTH.setdefault(profile_id, {})
        entry["cooldown_until"] = time.time() + max(5, int(ttl_seconds))
        entry["errors"] = int(entry.get("errors", 0) or 0) + 1


def record_profile_request(profile_id: str) -> None:
    if not profile_id:
        return
    with _STATE_LOCK:
        entry = _PROFILE_HEALTH.setdefault(profile_id, {})
        entry["requests"] = int(entry.get("requests", 0) or 0) + 1
        entry["last_used_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def reset_proxy_metrics() -> None:
    with _STATE_LOCK:
        for entry in _PROFILE_HEALTH.values():
            entry["requests"] = 0
            entry["errors"] = 0
            entry["last_used_at"] = ""


def mark_profile_healthy(profile_id: str, latency_ms: Optional[int] = None, exit_ip: Optional[str] = None) -> None:
    if not profile_id:
        return
    with _STATE_LOCK:
        entry = _PROFILE_HEALTH.setdefault(profile_id, {})
        entry["cooldown_until"] = 0
        if latency_ms is not None:
            entry["last_latency_ms"] = latency_ms
        if exit_ip:
            entry["last_exit_ip"] = exit_ip


def _interpolate_creds(username: str, country: str, session_mode: str, room_id: Optional[str]) -> str:
    if not username:
        return ""
    out = username
    if "{country}" in out:
        out = out.replace("{country}", (country or "us").lower())
    if "{COUNTRY}" in out:
        out = out.replace("{COUNTRY}", (country or "US").upper())
    if "{session}" in out:
        if session_mode == "sticky" and room_id:
            sess = hashlib.sha1(str(room_id).encode("utf-8")).hexdigest()[:10]
        else:
            sess = secrets.token_hex(5)
        out = out.replace("{session}", sess)
    return out


def format_proxy_url(profile: Dict[str, Any], room_id: Optional[str] = None) -> str:
    proto = str(profile.get("protocol") or "http").lower()
    endpoint = str(profile.get("endpoint") or "").strip()
    if not endpoint:
        return ""
    user = _interpolate_creds(
        str(profile.get("username") or ""),
        str(profile.get("country") or ""),
        str(profile.get("session_mode") or "rotating"),
        room_id,
    )
    pw = str(profile.get("password") or "")

    if proto in ("ws", "wss"):
        if "://" not in endpoint:
            endpoint = f"{proto}://{endpoint}"
        if user:
            parsed = urlparse(endpoint)
            auth = f"{quote(user, safe='')}:{quote(pw, safe='')}@" if pw else f"{quote(user, safe='')}@"
            hostport = f"{parsed.hostname}:{parsed.port}" if parsed.port else (parsed.hostname or "")
            path_q = parsed.path + (f"?{parsed.query}" if parsed.query else "")
            return f"{parsed.scheme}://{auth}{hostport}{path_q}"
        return endpoint

    auth = ""
    if user:
        auth = f"{quote(user, safe='')}:{quote(pw, safe='')}@" if pw else f"{quote(user, safe='')}@"
    return f"{proto}://{auth}{endpoint}"


def select_proxy_profile(
    room_id: Optional[str] = None,
    room_policy: Optional[str] = None,
    cfg: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """
    Selects the active proxy profile according to per-War-Room policy override
    and the global pool load-balancing strategy.
    Returns None when proxy routing is effectively OFF or no enabled profiles exist.
    """
    data = cfg if cfg is not None else load_proxy_config(include_secrets=True)
    policy = (room_policy or "inherit").strip().lower()
    if policy == "off":
        return None

    profiles = [p for p in (data.get("profiles") or []) if p.get("enabled") and p.get("endpoint")]
    if not profiles:
        return None

    if policy == "inherit" and not data.get("enabled"):
        return None

    now = time.time()
    with _STATE_LOCK:
        healthy = [
            p for p in profiles
            if now >= float((_PROFILE_HEALTH.get(p["id"]) or {}).get("cooldown_until", 0) or 0)
        ]
    candidates = healthy if healthy else profiles

    # Pinned room profile: "profile:<id>"
    if policy.startswith("profile:"):
        target_id = policy.split(":", 1)[1].strip()
        for p in candidates:
            if p["id"].lower() == target_id:
                return p
        # Fallback to exact profile even if cooling down, or first healthy candidate
        for p in profiles:
            if p["id"].lower() == target_id:
                return p
        return candidates[0]

    strategy = str(data.get("strategy") or "failover").lower()

    if strategy == "failover":
        return sorted(candidates, key=lambda x: (int(x.get("priority", 1)), x.get("name", "")))[0]

    if strategy == "sticky_room":
        key = str(room_id or "default")
        idx = int(hashlib.sha256(key.encode("utf-8")).hexdigest(), 16) % len(candidates)
        return candidates[idx]

    if strategy == "round_robin":
        global _RR_COUNTER
        with _STATE_LOCK:
            idx = _RR_COUNTER % len(candidates)
            _RR_COUNTER += 1
        return candidates[idx]

    if strategy == "weighted":
        # Smooth weighted selection proportional to `weight`
        with _STATE_LOCK:
            best = None
            best_score = -1e18
            total_w = sum(max(1, int(p.get("weight", 50))) for p in candidates)
            for p in candidates:
                pid = p["id"]
                w = max(1, int(p.get("weight", 50)))
                cur = _WEIGHTED_COUNTS.get(pid, 0) + w
                _WEIGHTED_COUNTS[pid] = cur
                if cur > best_score:
                    best_score = cur
                    best = p
            if best is not None:
                _WEIGHTED_COUNTS[best["id"]] -= total_w
                return best

    return candidates[0]


def get_room_proxy_policy(room_id: Optional[str]) -> str:
    if not room_id:
        return "inherit"
    try:
        from services.war_room.execution import load_rooms
        rid = str(room_id).strip()
        for r in load_rooms():
            if r.get("id") == rid:
                return str(r.get("proxy_policy") or "inherit").strip()
    except Exception:
        pass
    return "inherit"


def build_proxy_env_vars(
    room_id: Optional[str] = None,
    room_policy: Optional[str] = None,
) -> Tuple[Dict[str, str], Optional[Dict[str, Any]], str, str]:
    """
    Returns (env_vars, selected_profile, mode, proxy_domains).
    Returns ({}, None, "on_demand", "") when proxy is disabled for this turn.
    """
    cfg = load_proxy_config(include_secrets=True)
    eff_policy = room_policy if room_policy is not None else get_room_proxy_policy(room_id)
    prof = select_proxy_profile(room_id=room_id, room_policy=eff_policy, cfg=cfg)
    if not prof:
        return {}, None, cfg.get("mode", "on_demand"), ""

    url = format_proxy_url(prof, room_id=room_id)
    if not url:
        return {}, None, cfg.get("mode", "on_demand"), ""

    record_profile_request(prof["id"])

    mode = str(cfg.get("mode") or "on_demand").lower()
    proxy_domains = str(cfg.get("proxy_domains") or "").strip()
    proto = str(prof.get("protocol") or "http").lower()

    env: Dict[str, str] = {
        "NEXUS_PROXY_MODE": mode,
        "NEXUS_PROXY_PROFILE": str(prof.get("name") or prof.get("id")),
    }
    if proxy_domains:
        env["NEXUS_PROXY_DOMAINS"] = proxy_domains
    if prof.get("insecure"):
        env["NEXUS_PROXY_INSECURE"] = "1"

    if proto in ("ws", "wss"):
        env["NEXUS_WS_PROXY_URL"] = url
    else:
        env["NEXUS_PROXY_URL"] = url
        if mode == "global":
            no_proxy_parts = [x.strip() for x in str(cfg.get("no_proxy") or DEFAULT_NO_PROXY).split(",") if x.strip()]
            if cfg.get("bypass_llm_apis", True):
                for d in LLM_API_BYPASS_DOMAINS.split(","):
                    if d not in no_proxy_parts:
                        no_proxy_parts.append(d)
            no_proxy_val = ",".join(no_proxy_parts)
            env["HTTP_PROXY"] = url
            env["HTTPS_PROXY"] = url
            env["ALL_PROXY"] = url
            env["http_proxy"] = url
            env["https_proxy"] = url
            env["NO_PROXY"] = no_proxy_val
            env["no_proxy"] = no_proxy_val

    return env, prof, mode, proxy_domains


_PROXY_TRIGGER_RE = re.compile(
    r"(?:https?://|"
    r"\b(?:curl|wget|scrape|scraping|scraper|crawl|crawling|crawler|web\s*fetch|playwright|puppeteer|selenium|headless)\b|"
    r"\b(?:403|429|503|geo[- ]?block\w*|ip[- ]?block\w*|rate[- ]?limit\w*|blocked\s+by\s+ip)\b|"
    r"\b(?:proxy|proxies|residential\s+ip)\b)",
    re.IGNORECASE,
)


def _extract_trigger_focus(prompt_text: str) -> str:
    """Extracts the active user message / directive so system-prompt boilerplate never false-triggers."""
    text = str(prompt_text or "")
    if not text:
        return ""
    for marker in (
        "CURRENT INCOMING MESSAGE FROM SENDER",
        "CURRENT DIRECTIVE",
        "OPERATOR DIRECTIVE",
        "USER DIRECTIVE",
        "TASK DIRECTIVE",
    ):
        idx = text.rfind(marker)
        if idx != -1:
            return text[idx:]
    return text[-1000:] if len(text) > 1000 else text


def should_inject_proxy_hint(
    prompt_text: str,
    room_policy: str = "inherit",
    mode: str = "on_demand",
    proxy_domains: str = "",
) -> bool:
    """
    BL-SYS-14: Zero-token trigger gate.
    Returns True ONLY when the room is pinned to a profile, mode is global,
    or the active user message/directive matches a web/scraping/block/proxy trigger.
    Normal chat, coding, and DevOps turns return False (0 prompt tokens added).
    """
    pol = str(room_policy or "inherit").strip().lower()
    if pol == "off":
        return False
    if pol.startswith("profile:") or str(mode or "").lower() == "global":
        return True
    focus = _extract_trigger_focus(prompt_text)
    if not focus:
        return False
    if _PROXY_TRIGGER_RE.search(focus):
        return True
    if proxy_domains:
        low_focus = focus.lower()
        for raw_d in str(proxy_domains).split(","):
            dom = raw_d.strip().lstrip("*.").lower()
            if dom and dom in low_focus:
                return True
    return False


def get_proxy_prompt_hint(
    selected_profile: Optional[Dict[str, Any]],
    mode: str = "on_demand",
    proxy_domains: str = "",
) -> str:
    """
    Ultra-compact (~12 tokens) runtime hint injected ONLY when triggered.
    Never includes usernames, passwords, or raw endpoints.
    """
    if not selected_profile:
        return ""
    proto = str(selected_profile.get("protocol") or "http").lower()
    var_name = "$NEXUS_WS_PROXY_URL" if proto in ("ws", "wss") else "$NEXUS_PROXY_URL"
    dom_note = "/$NEXUS_PROXY_DOMAINS" if proxy_domains else ""
    if mode == "global" and proto not in ("ws", "wss"):
        return f"\n[PROXY]: Global HTTP_PROXY & {var_name} active.\n"
    return f"\n[PROXY]: {var_name} (direct first; use on 403/429/geo-block{dom_note}).\n"


def _scrub_secret_from_text(text: str, secret: str) -> str:
    if not text:
        return ""
    out = text
    if secret:
        out = out.replace(secret, "***").replace(quote(secret, safe=""), "***")
    return re.sub(r"(https?|socks5h?|wss?)://[^:@\s]+:[^@\s]+@", r"\1://***:***@", out)


def test_proxy_profile(raw_profile: Dict[str, Any], room_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Tests connectivity to a proxy profile (HTTP/HTTPS/SOCKS5H via ipify exit-IP check;
    WS/WSS via TCP/TLS + WebSocket Upgrade handshake). Never leaks credentials.
    """
    existing = load_proxy_config(include_secrets=True)
    existing_pw = {p["id"]: p.get("password", "") for p in existing.get("profiles", [])}.get(
        str(raw_profile.get("id") or "").strip(), ""
    )
    prof = _sanitize_profile(raw_profile, existing_password=existing_pw)
    if not prof["endpoint"]:
        return {"ok": False, "detail": "Proxy endpoint is required."}

    url = format_proxy_url(prof, room_id=room_id)
    proto = prof["protocol"]
    secret = prof.get("password", "")
    t0 = time.monotonic()

    if proto in ("ws", "wss"):
        try:
            parsed = urlparse(url)
            host = parsed.hostname
            port = parsed.port or (443 if proto == "wss" else 80)
            path = (parsed.path or "/") + (f"?{parsed.query}" if parsed.query else "")
            if not host:
                return {"ok": False, "detail": "Invalid WebSocket URL."}
            sock = socket.create_connection((host, port), timeout=8)
            try:
                if proto == "wss":
                    ctx = ssl.create_default_context()
                    if prof.get("insecure"):
                        ctx.check_hostname = False
                        ctx.verify_mode = ssl.CERT_NONE
                    sock = ctx.wrap_socket(sock, server_hostname=host)
                ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
                req_lines = [
                    f"GET {path} HTTP/1.1",
                    f"Host: {host}:{port}",
                    "Upgrade: websocket",
                    "Connection: Upgrade",
                    f"Sec-WebSocket-Key: {ws_key}",
                    "Sec-WebSocket-Version: 13",
                ]
                if prof.get("username"):
                    tok = base64.b64encode(f"{prof['username']}:{secret}".encode("utf-8")).decode("ascii")
                    req_lines.append(f"Authorization: Basic {tok}")
                sock.sendall(("\r\n".join(req_lines) + "\r\n\r\n").encode("utf-8"))
                resp = sock.recv(512).decode("utf-8", errors="replace")
            finally:
                sock.close()
            latency_ms = int((time.monotonic() - t0) * 1000)
            first_line = (resp.splitlines()[0] if resp else "").strip()
            ok = "101" in first_line
            if ok:
                mark_profile_healthy(prof["id"], latency_ms=latency_ms, exit_ip="WS 101")
                return {"ok": True, "exit_ip": "WS 101", "latency_ms": latency_ms, "detail": first_line}
            return {"ok": False, "latency_ms": latency_ms, "detail": _scrub_secret_from_text(first_line or "WebSocket handshake rejected", secret)}
        except Exception as e:
            return {"ok": False, "detail": _scrub_secret_from_text(str(e), secret)}

    # HTTP / HTTPS / SOCKS5H test via curl (supports socks5h natively without PySocks)
    curl_bin = shutil.which("curl")
    if curl_bin:
        try:
            curl_cmd = [curl_bin, "-sS", "--max-time", "10"]
            if proto == "https" and prof.get("insecure"):
                curl_cmd.append("--proxy-insecure")
            curl_cmd.extend(["-x", url, "https://api.ipify.org?format=json"])
            proc = subprocess.run(
                curl_cmd,
                capture_output=True,
                text=True,
                timeout=12,
            )
            latency_ms = int((time.monotonic() - t0) * 1000)
            if proc.returncode == 0 and proc.stdout.strip():
                try:
                    ip_val = json.loads(proc.stdout.strip()).get("ip") or proc.stdout.strip()[:48]
                except Exception:
                    ip_val = proc.stdout.strip()[:48]
                mark_profile_healthy(prof["id"], latency_ms=latency_ms, exit_ip=str(ip_val))
                return {"ok": True, "exit_ip": str(ip_val), "latency_ms": latency_ms, "detail": f"Connected via {proto.upper()}"}
            err_msg = _scrub_secret_from_text((proc.stderr or proc.stdout or f"curl exit {proc.returncode}").strip(), secret)
            mark_profile_unhealthy(prof["id"], ttl_seconds=60)
            return {"ok": False, "latency_ms": latency_ms, "detail": err_msg[:220]}
        except Exception as e:
            return {"ok": False, "detail": _scrub_secret_from_text(str(e), secret)}

    # Fallback to urllib for HTTP/HTTPS if curl is absent
    try:
        import urllib.request
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": url, "https": url}))
        with opener.open("https://api.ipify.org?format=json", timeout=10) as resp:
            body = resp.read().decode("utf-8", errors="replace")
        latency_ms = int((time.monotonic() - t0) * 1000)
        ip_val = json.loads(body).get("ip") or body.strip()[:48]
        mark_profile_healthy(prof["id"], latency_ms=latency_ms, exit_ip=str(ip_val))
        return {"ok": True, "exit_ip": str(ip_val), "latency_ms": latency_ms, "detail": f"Connected via {proto.upper()}"}
    except Exception as e:
        mark_profile_unhealthy(prof["id"], ttl_seconds=60)
        return {"ok": False, "detail": _scrub_secret_from_text(str(e), secret)}


def get_next_proxy_payload(
    room_id: Optional[str] = None,
    failed_id: Optional[str] = None,
    room_policy: Optional[str] = None,
) -> Dict[str, Any]:
    """
    BL-SYS-13: Localhost-only mid-script rotation helper.
    Optionally marks `failed_id` unhealthy (60s cooldown) before selecting the next healthy profile.
    """
    if failed_id:
        mark_profile_unhealthy(failed_id.strip(), ttl_seconds=60)
    cfg = load_proxy_config(include_secrets=True)
    eff_policy = room_policy if room_policy is not None else get_room_proxy_policy(room_id)
    prof = select_proxy_profile(room_id=room_id, room_policy=eff_policy, cfg=cfg)
    if not prof:
        return {"ok": False, "reason": "proxy_disabled_or_no_profiles"}
    url = format_proxy_url(prof, room_id=room_id)
    if not url:
        return {"ok": False, "reason": "invalid_profile_endpoint"}
    record_profile_request(prof["id"])
    return {
        "ok": True,
        "profile_id": prof["id"],
        "profile_name": prof.get("name") or prof["id"],
        "protocol": prof.get("protocol") or "http",
        "url": url,
        "insecure": bool(prof.get("insecure", False)),
        "mode": cfg.get("mode") or "on_demand",
        "strategy": cfg.get("strategy") or "failover",
        "country": prof.get("country") or "",
        "session_mode": prof.get("session_mode") or "rotating",
    }
