"""
NexusDesk Cross-Platform Compatibility Layer (BL-DIST-07 Phase 1)

Centralizes all OS-specific runtime behavior so NexusDesk automatically adapts
across Linux VPS (multi-user systemd), macOS (single-user desktop), and Windows
(single-user desktop) while keeping Linux VPS behavior 100% identical.

Rule: Never import `pwd`, `grp`, `fcntl`, or call `os.geteuid()`, `os.killpg()`,
`os.getpgid()`, `sudo`, `systemctl`, `crontab`, or `/proc` directly outside this module.
"""

from __future__ import annotations

import getpass
import os
import shlex
import shutil
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import psutil

try:
    import pwd  # type: ignore[import-not-found]
except ImportError:  # Windows
    pwd = None  # type: ignore[assignment]

IS_WINDOWS: bool = sys.platform.startswith("win") or os.name == "nt"
IS_MACOS: bool = sys.platform == "darwin"
IS_LINUX: bool = sys.platform.startswith("linux")
IS_POSIX: bool = os.name == "posix"


def get_os_name() -> str:
    """Return canonical OS identifier: 'windows', 'macos', 'linux', or raw sys.platform."""
    if IS_WINDOWS:
        return "windows"
    if IS_MACOS:
        return "macos"
    if IS_LINUX:
        return "linux"
    return sys.platform


def is_root() -> bool:
    """True only when running as root (UID 0) on a POSIX host."""
    if not IS_POSIX or not hasattr(os, "geteuid"):
        return False
    try:
        return os.geteuid() == 0
    except Exception:
        return False


def has_systemd() -> bool:
    """True when running on a Linux host booted with systemd."""
    return bool(
        IS_LINUX
        and shutil.which("systemctl") is not None
        and Path("/run/systemd/system").exists()
    )


def is_linux_multiuser() -> bool:
    """
    True on Linux VPS hosts where cross-user fleet isolation (`sudo -u`, `/home/*`) is supported.
    Always False on Windows and macOS, or when `NEXUSDESK_SINGLE_USER=true`.
    """
    if not IS_LINUX:
        return False
    if os.environ.get("NEXUSDESK_SINGLE_USER", "").strip().lower() in ("1", "true", "yes", "on"):
        return False
    if os.environ.get("NEXUSDESK_MULTI_USER", "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    return bool(is_root() or shutil.which("sudo") is not None)


def get_current_username() -> str:
    """Return the active OS username across Linux, macOS, and Windows."""
    if pwd is not None and hasattr(os, "getuid"):
        try:
            return pwd.getpwuid(os.getuid()).pw_name
        except Exception:
            pass
    try:
        u = getpass.getuser()
        if u:
            return u
    except Exception:
        pass
    return os.environ.get("USERNAME") or os.environ.get("USER") or "user"


def get_user_uid_gid(username: Optional[str] = None) -> Tuple[int, int]:
    """Return (uid, gid) for a POSIX username, or (0, 0) on Windows."""
    if IS_WINDOWS:
        return 0, 0
    if pwd is not None and username:
        try:
            pw = pwd.getpwnam(username)
            return int(pw.pw_uid), int(pw.pw_gid)
        except KeyError:
            pass
    if IS_POSIX and hasattr(os, "getuid") and hasattr(os, "getgid"):
        try:
            return int(os.getuid()), int(os.getgid())
        except Exception:
            pass
    return 0, 0


def get_username_by_uid(uid: int) -> Optional[str]:
    """Resolve a numeric UID to a username on POSIX; returns current user on Windows for uid 0."""
    if pwd is not None:
        try:
            return pwd.getpwuid(uid).pw_name
        except Exception:
            return None
    if IS_WINDOWS and uid == 0:
        return get_current_username()
    return None


def get_home_dir(username: Optional[str] = None) -> Path:
    """Resolve home directory for `username` across Linux, macOS, and Windows."""
    cur_user = get_current_username()
    if not username or username == cur_user:
        return Path.home()
    if pwd is not None:
        try:
            return Path(pwd.getpwnam(username).pw_dir)
        except KeyError:
            pass
    if IS_MACOS:
        return Path("/Users") / username
    if IS_LINUX:
        return Path("/home") / username
    return Path.home()


def iter_system_users(min_uid: int = 1000) -> List[Tuple[str, Path]]:
    """
    Return [(username, home_dir)] for candidate agent users on this host.
    - Linux multi-user: real users with UID >= min_uid (excluding nobody).
    - Windows / macOS / single-user: current OS user only.
    """
    cur_u = get_current_username()
    if not is_linux_multiuser() or pwd is None:
        return [(cur_u, Path.home())]

    users: List[Tuple[str, Path]] = []
    seen = set()
    try:
        for entry in sorted(pwd.getpwall(), key=lambda e: e.pw_uid):
            if entry.pw_uid < min_uid or entry.pw_name == "nobody":
                continue
            home = Path(entry.pw_dir)
            if home.is_dir() and entry.pw_name not in seen:
                seen.add(entry.pw_name)
                users.append((entry.pw_name, home))
    except Exception:
        pass

    if not users:
        users.append((cur_u, Path.home()))
    return users


def is_abs_path(raw: Optional[str]) -> bool:
    """Cross-platform absolute path check (supports POSIX '/...' and Windows 'C:\\...' / UNC)."""
    if not raw or not str(raw).strip():
        return False
    s = str(raw).strip()
    if s.startswith("/"):
        return True
    if Path(s).is_absolute():
        return True
    # Also recognize Windows drive paths even if inspected on POSIX during tests
    if len(s) >= 3 and s[0].isalpha() and s[1] == ":" and s[2] in ("\\", "/"):
        return True
    return False


_POSIX_PROTECTED_DIRS = {
    "/", "/etc", "/bin", "/sbin", "/usr", "/var", "/proc", "/sys", "/dev", "/boot",
    "/System", "/Library", "/private/etc", "/private/var",
}
_WIN_PROTECTED_DIRS = {
    "c:\\", "c:/", "c:\\windows", "c:\\program files", "c:\\program files (x86)", "c:\\programdata",
}


def is_protected_system_dir(path_str: str) -> bool:
    """Guard against pointing workspace/sandbox roots at OS system directories."""
    raw = str(path_str or "").strip()
    if raw in _POSIX_PROTECTED_DIRS:
        return True
    if IS_WINDOWS:
        raw_low = raw.replace("/", "\\").rstrip("\\").lower()
        if len(raw_low) == 2 and raw_low[1] == ":":
            return True
        if raw_low in _WIN_PROTECTED_DIRS or f"{raw_low}\\" in _WIN_PROTECTED_DIRS:
            return True
    try:
        norm = str(Path(raw).resolve())
    except Exception:
        norm = raw
    if norm in _POSIX_PROTECTED_DIRS:
        return True
    if IS_WINDOWS:
        low = norm.replace("/", "\\").rstrip("\\").lower()
        if len(low) == 2 and low[1] == ":":
            return True
        if low in _WIN_PROTECTED_DIRS or f"{low}\\" in _WIN_PROTECTED_DIRS:
            return True
    return False


def safe_chmod(path: Union[str, Path], mode: int) -> None:
    """Apply POSIX file/dir permissions; no-op on Windows."""
    if IS_WINDOWS:
        return
    try:
        os.chmod(str(path), mode)
    except Exception:
        pass


def safe_chown(path: Union[str, Path], user: str, group: Optional[str] = None) -> None:
    """Apply POSIX file ownership when available; no-op on Windows or non-multi-user hosts."""
    if IS_WINDOWS or not hasattr(shutil, "chown"):
        return
    try:
        shutil.chown(str(path), user=user, group=group or user)
    except Exception:
        pass


def get_disk_usage_path(preferred: Optional[Path] = None) -> str:
    """Return a valid mount/drive path for psutil.disk_usage() on any OS."""
    if preferred is not None:
        try:
            if preferred.exists():
                return str(preferred)
        except Exception:
            pass
    anchor = Path.home().anchor
    return anchor if anchor else os.path.abspath(os.sep)


def get_venv_python(root_dir: Path) -> Path:
    """Return the local .venv Python interpreter path for the current OS."""
    if IS_WINDOWS:
        return root_dir / ".venv" / "Scripts" / "python.exe"
    return root_dir / ".venv" / "bin" / "python"


def get_xdg_runtime_dir(uid: int) -> str:
    """Return XDG_RUNTIME_DIR on Linux, or OS temp directory elsewhere."""
    import tempfile

    if IS_LINUX:
        cand = Path(f"/run/user/{uid}")
        if cand.exists():
            return str(cand)
        return "/tmp"
    return tempfile.gettempdir()


def subprocess_new_group_kwargs() -> Dict[str, Any]:
    """Kwargs for spawning a subprocess in its own process group across POSIX and Windows."""
    if IS_WINDOWS:
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        return {"creationflags": flags}
    return {"start_new_session": True}


def subprocess_detached_kwargs() -> Dict[str, Any]:
    """Kwargs for spawning a detached background subprocess across POSIX and Windows."""
    if IS_WINDOWS:
        flags = (
            getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        )
        return {"creationflags": flags}
    return {"start_new_session": True}


def find_executable(name: str, extra_candidates: Optional[List[Path]] = None) -> Optional[str]:
    """Locate an executable on any OS, checking explicit candidates and PATH (.exe/.cmd on Windows)."""
    if extra_candidates:
        exts = ("", ".exe", ".cmd", ".bat") if IS_WINDOWS else ("",)
        for cand in extra_candidates:
            for ext in exts:
                p = Path(f"{cand}{ext}") if (ext and not str(cand).lower().endswith(ext)) else cand
                try:
                    if p.exists() and p.is_file():
                        return str(p)
                except Exception:
                    continue
    found = shutil.which(name)
    if found:
        return found
    if IS_WINDOWS:
        for ext in (".exe", ".cmd", ".bat"):
            found = shutil.which(f"{name}{ext}")
            if found:
                return found
    return None


def is_pid_running(pid: Any) -> bool:
    """Cross-platform check whether a PID is alive and not a zombie (no /proc required)."""
    try:
        p_int = int(pid or 0)
        if p_int <= 0:
            return False
        proc = psutil.Process(p_int)
        if not proc.is_running():
            return False
        return proc.status() != psutil.STATUS_ZOMBIE
    except (psutil.NoSuchProcess, psutil.ZombieProcess):
        return False
    except psutil.AccessDenied:
        # Process exists, owned by another user
        return True
    except Exception:
        return False


def send_soft_interrupt(proc_or_pid: Any) -> bool:
    """Send a graceful interrupt (SIGINT on POSIX, CTRL_BREAK_EVENT/terminate on Windows)."""
    pid = getattr(proc_or_pid, "pid", None) if not isinstance(proc_or_pid, int) else proc_or_pid
    if not pid:
        return False
    pid = int(pid)
    if IS_POSIX and hasattr(os, "killpg") and hasattr(os, "getpgid"):
        try:
            os.killpg(os.getpgid(pid), signal.SIGINT)
            return True
        except Exception:
            pass
    if IS_WINDOWS:
        ctrl_break = getattr(signal, "CTRL_BREAK_EVENT", None)
        if ctrl_break is not None:
            try:
                os.kill(pid, ctrl_break)
                return True
            except Exception:
                pass
    try:
        if hasattr(proc_or_pid, "terminate"):
            proc_or_pid.terminate()
            return True
        psutil.Process(pid).terminate()
        return True
    except Exception:
        return False


def terminate_process_tree(proc_or_pid: Any, force: bool = False) -> bool:
    """
    Terminate or force-kill a subprocess and all its descendants across Linux, macOS, and Windows.
    On POSIX, uses process-group kill (`os.killpg`) first so cross-user/sudo children are included,
    then falls back to `psutil` recursive tree termination.
    """
    pid = getattr(proc_or_pid, "pid", None) if not isinstance(proc_or_pid, int) else proc_or_pid
    if not pid:
        return False
    pid = int(pid)
    acted = False

    if IS_POSIX and hasattr(os, "killpg") and hasattr(os, "getpgid"):
        sig = signal.SIGKILL if force else signal.SIGTERM
        try:
            os.killpg(os.getpgid(pid), sig)
            acted = True
        except Exception:
            pass

    try:
        parent = psutil.Process(pid)
        children = parent.children(recursive=True)
        for ch in reversed(children):
            try:
                if force:
                    ch.kill()
                else:
                    ch.terminate()
                acted = True
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
        try:
            if force:
                parent.kill()
            else:
                parent.terminate()
            acted = True
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        if not acted and not isinstance(proc_or_pid, int):
            try:
                if force and hasattr(proc_or_pid, "kill"):
                    proc_or_pid.kill()
                    acted = True
                elif hasattr(proc_or_pid, "terminate"):
                    proc_or_pid.terminate()
                    acted = True
            except Exception:
                pass
    except Exception:
        pass
    return acted


def inspect_process_tree_cmds(root_pid: int) -> List[Tuple[int, str]]:
    """
    Return [(pid, cmdline_str)] for child processes under `root_pid`.
    Uses `psutil` cross-platform; on Linux also merges any pgid peers from `/proc`
    so cross-user `sudo` sub-trees remain visible.
    """
    found: Dict[int, str] = {}
    try:
        parent = psutil.Process(int(root_pid))
        for ch in parent.children(recursive=True):
            try:
                cmdline = " ".join(ch.cmdline() or []).strip()
                if cmdline:
                    found[ch.pid] = cmdline
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
    except Exception:
        pass

    if IS_LINUX and Path("/proc").is_dir():
        try:
            pgid = int(root_pid)
            for entry in os.listdir("/proc"):
                if not entry.isdigit():
                    continue
                pid = int(entry)
                if pid == pgid or pid in found:
                    continue
                try:
                    with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="ignore") as sf:
                        stat_str = sf.read()
                    rpar = stat_str.rfind(")")
                    fields = stat_str[rpar + 2:].split()
                    if len(fields) >= 3 and int(fields[2]) == pgid:
                        with open(f"/proc/{pid}/cmdline", "rb") as cf:
                            raw = cf.read().replace(b"\x00", b" ").decode("utf-8", errors="replace").strip()
                        if raw:
                            found[pid] = raw
                except Exception:
                    continue
        except Exception:
            pass

    return list(found.items())


def inspect_process_tree_io_rchar(root_pid: int) -> int:
    """
    Sum read character/byte counters across `root_pid` and its descendants to detect
    live network/file throughput across Linux, macOS, and Windows.
    """
    total = 0
    seen_pids = set()

    try:
        parent = psutil.Process(int(root_pid))
        procs = [parent] + parent.children(recursive=True)
        for p in procs:
            seen_pids.add(p.pid)
            try:
                io = p.io_counters()
                val = getattr(io, "read_chars", None)
                if val is None:
                    val = getattr(io, "read_bytes", 0)
                total += int(val or 0)
            except (psutil.NoSuchProcess, psutil.AccessDenied, AttributeError, NotImplementedError):
                continue
    except Exception:
        pass

    if IS_LINUX and Path("/proc").is_dir():
        try:
            pgid = int(root_pid)
            for entry in os.listdir("/proc"):
                if not entry.isdigit():
                    continue
                pid = int(entry)
                if pid in seen_pids:
                    continue
                try:
                    with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="ignore") as sf:
                        stat_str = sf.read()
                    rpar = stat_str.rfind(")")
                    fields = stat_str[rpar + 2:].split()
                    if len(fields) >= 3 and int(fields[2]) == pgid:
                        with open(f"/proc/{pid}/io", "r", encoding="utf-8", errors="ignore") as iof:
                            for line in iof:
                                if line.startswith("rchar:"):
                                    total += int(line.split(":")[1].strip())
                                    break
                except Exception:
                    continue
        except Exception:
            pass

    return total


def build_user_exec_cmd(
    exec_user: Optional[str],
    cmd: List[str],
    env_overrides: Optional[Dict[str, str]] = None,
) -> Tuple[List[str], Optional[Dict[str, str]]]:
    """
    Build a cross-platform subprocess argv + env tuple.
    - Single-user (Windows, macOS, or non-root Linux running as self): runs `cmd` directly
      with merged `env` dict (no `sudo`, no `env` binary).
    - Multi-user Linux (root or cross-user switch): wraps with `sudo -u <exec_user> -H ... --`.
    """
    cur_user = get_current_username()
    target_user = (exec_user or "").strip() or cur_user
    overrides = {str(k): str(v) for k, v in (env_overrides or {}).items()}

    use_sudo = (
        is_linux_multiuser()
        and (is_root() or target_user != cur_user)
    )
    if use_sudo:
        env_args = [f"{k}={v}" for k, v in overrides.items()]
        return ["sudo", "-u", target_user, "-H"] + env_args + ["--"] + list(cmd), None

    merged_env = os.environ.copy()
    merged_env.update(overrides)
    return list(cmd), merged_env


def build_shell_exec_argv(command: str, use_umask: bool = True) -> List[str]:
    """Return a cross-platform argv list to execute a shell command string."""
    if IS_WINDOWS:
        comspec = os.environ.get("COMSPEC") or shutil.which("cmd.exe") or "cmd.exe"
        return [comspec, "/c", command]
    wrapped = f"umask 000 && {command}" if use_umask else command
    bash_bin = shutil.which("bash") or "/bin/bash"
    if Path(bash_bin).exists():
        return [bash_bin, "-c", wrapped]
    return ["/bin/sh", "-c", wrapped]


def schedule_self_restart(base_dir: Path, service_name: str = "nexusdesk") -> Dict[str, Any]:
    """
    Trigger a detached restart of NexusDesk across systemd Linux, macOS/Linux foreground,
    and Windows foreground modes without requiring bash/nohup on Windows.
    """
    cur_pid = os.getpid()
    srv_py = str(base_dir / "backend" / "server.py")
    log_f = str(base_dir / "nexusdesk.log")

    if has_systemd():
        try:
            chk = subprocess.run(
                ["systemctl", "is-active", service_name],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if chk.stdout.strip() == "active":
                restart_script = (
                    f"sleep 0.6 && "
                    f"(sudo -n systemctl restart --no-block {service_name} || "
                    f"systemctl restart --no-block {service_name} || "
                    f"sudo -n /etc/init.d/{service_name} restart)"
                )
                subprocess.Popen(
                    ["nohup", "bash", "-c", restart_script],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    **subprocess_detached_kwargs(),
                )
                return {"mode": "systemd", "service": f"{service_name}.service"}
        except Exception:
            pass

    if IS_WINDOWS:
        helper_code = (
            "import os, subprocess, sys, time\n"
            f"pid = {cur_pid}\n"
            f"srv = {srv_py!r}\n"
            f"log_path = {log_f!r}\n"
            "time.sleep(0.8)\n"
            "try:\n"
            "    import psutil\n"
            "    psutil.Process(pid).terminate()\n"
            "except Exception:\n"
            "    try:\n"
            "        os.kill(pid, 15)\n"
            "    except Exception:\n"
            "        pass\n"
            "time.sleep(0.8)\n"
            "with open(log_path, 'a', encoding='utf-8') as lf:\n"
            "    subprocess.Popen([sys.executable, srv], stdout=lf, stderr=lf, "
            "creationflags=getattr(subprocess, 'DETACHED_PROCESS', 0x8) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0x200))\n"
        )
        subprocess.Popen(
            [sys.executable, "-c", helper_code],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **subprocess_detached_kwargs(),
        )
        return {"mode": "windows-foreground", "service": "nexusdesk (windows)"}

    # POSIX foreground (macOS or Linux without systemd)
    py_bin = shlex.quote(sys.executable)
    srv_q = shlex.quote(srv_py)
    log_q = shlex.quote(log_f)
    restart_script = (
        f"sleep 0.6 && kill {cur_pid} && sleep 0.5 && "
        f"nohup {py_bin} {srv_q} >> {log_q} 2>&1 &"
    )
    subprocess.Popen(
        ["bash", "-c", restart_script],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **subprocess_detached_kwargs(),
    )
    return {"mode": "posix-foreground", "service": f"nexusdesk ({get_os_name()})"}
