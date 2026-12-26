"""
Unit tests for BL-DIST-07 Phase 1: Cross-Platform Compatibility Shim (`backend/core/platform_compat.py`).
Covers Linux multi-user VPS behavior, simulated macOS single-user mode, and simulated Windows mode.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from core import platform_compat as pc


class TestPlatformCompat(unittest.TestCase):
    def test_is_abs_path_cross_platform(self):
        self.assertTrue(pc.is_abs_path("/home/nexus_shared/sandboxes"))
        self.assertTrue(pc.is_abs_path("C:\\Users\\demo\\NexusDesk"))
        self.assertTrue(pc.is_abs_path("D:/workspace/project"))
        self.assertFalse(pc.is_abs_path("scratch/output.txt"))
        self.assertFalse(pc.is_abs_path("./deliverables"))
        self.assertFalse(pc.is_abs_path(""))
        self.assertFalse(pc.is_abs_path(None))

    def test_is_protected_system_dir(self):
        self.assertTrue(pc.is_protected_system_dir("/"))
        self.assertTrue(pc.is_protected_system_dir("/etc"))
        self.assertTrue(pc.is_protected_system_dir("/usr"))
        self.assertFalse(pc.is_protected_system_dir("/tmp/nexusdesk_test_workspace"))

        with mock.patch.object(pc, "IS_WINDOWS", True):
            self.assertTrue(pc.is_protected_system_dir("C:\\"))
            self.assertTrue(pc.is_protected_system_dir("C:\\Windows"))
            self.assertTrue(pc.is_protected_system_dir("C:\\Program Files"))
            self.assertFalse(pc.is_protected_system_dir("C:\\Users\\tester\\NexusDesk"))

    def test_get_venv_python_linux_and_windows(self):
        root = Path("/tmp/demo_repo")
        with mock.patch.object(pc, "IS_WINDOWS", False):
            self.assertEqual(pc.get_venv_python(root), root / ".venv" / "bin" / "python")
        with mock.patch.object(pc, "IS_WINDOWS", True):
            self.assertEqual(pc.get_venv_python(root), root / ".venv" / "Scripts" / "python.exe")

    def test_subprocess_group_kwargs(self):
        with mock.patch.object(pc, "IS_WINDOWS", False):
            self.assertEqual(pc.subprocess_new_group_kwargs(), {"start_new_session": True})
            self.assertEqual(pc.subprocess_detached_kwargs(), {"start_new_session": True})
        with mock.patch.object(pc, "IS_WINDOWS", True):
            kw = pc.subprocess_new_group_kwargs()
            self.assertIn("creationflags", kw)
            self.assertNotIn("start_new_session", kw)
            dkw = pc.subprocess_detached_kwargs()
            self.assertIn("creationflags", dkw)
            self.assertNotIn("start_new_session", dkw)

    def test_build_user_exec_cmd_single_vs_multi_user(self):
        # Simulated Windows: never uses sudo or env binary; passes env dict directly
        with mock.patch.object(pc, "IS_WINDOWS", True), mock.patch.object(pc, "IS_LINUX", False):
            argv, env = pc.build_user_exec_cmd("other_user", ["claude", "-p", "hi"], {"FOO": "bar"})
            self.assertEqual(argv, ["claude", "-p", "hi"])
            self.assertIsInstance(env, dict)
            self.assertEqual(env["FOO"], "bar")

        # Simulated macOS: never uses sudo
        with mock.patch.object(pc, "IS_WINDOWS", False), mock.patch.object(pc, "IS_LINUX", False), mock.patch.object(pc, "IS_MACOS", True):
            argv, env = pc.build_user_exec_cmd("other_user", ["claude", "-p", "hi"], {"FOO": "bar"})
            self.assertEqual(argv, ["claude", "-p", "hi"])
            self.assertIsInstance(env, dict)
            self.assertEqual(env["FOO"], "bar")

        # Linux multi-user switching to another user -> sudo -u
        with (
            mock.patch.object(pc, "IS_WINDOWS", False),
            mock.patch.object(pc, "IS_LINUX", True),
            mock.patch.object(pc, "is_linux_multiuser", return_value=True),
            mock.patch.object(pc, "is_root", return_value=False),
            mock.patch.object(pc, "get_current_username", return_value="myvirtualcoder"),
        ):
            argv, env = pc.build_user_exec_cmd("thecodexer", ["codex", "exec"], {"FOO": "bar"})
            self.assertEqual(argv[:4], ["sudo", "-u", "thecodexer", "-H"])
            self.assertIn("FOO=bar", argv)
            self.assertIn("--", argv)
            self.assertIsNone(env)

            # Same non-root user -> direct exec with env dict
            argv_self, env_self = pc.build_user_exec_cmd("myvirtualcoder", ["codex", "exec"], {"FOO": "bar"})
            self.assertEqual(argv_self, ["codex", "exec"])
            self.assertEqual(env_self["FOO"], "bar")

    def test_build_shell_exec_argv(self):
        with mock.patch.object(pc, "IS_WINDOWS", True), mock.patch.dict(os.environ, {"COMSPEC": "C:\\Windows\\System32\\cmd.exe"}):
            argv = pc.build_shell_exec_argv("echo hello", use_umask=True)
            self.assertEqual(argv, ["C:\\Windows\\System32\\cmd.exe", "/c", "echo hello"])

        with mock.patch.object(pc, "IS_WINDOWS", False):
            argv = pc.build_shell_exec_argv("echo hello", use_umask=True)
            self.assertEqual(argv[1:], ["-c", "umask 000 && echo hello"])

    def test_single_user_env_override_disables_multiuser(self):
        with mock.patch.object(pc, "IS_LINUX", True), mock.patch.dict(os.environ, {"NEXUSDESK_SINGLE_USER": "true"}):
            self.assertFalse(pc.is_linux_multiuser())

    def test_user_helpers_without_pwd(self):
        with (
            mock.patch.object(pc, "pwd", None),
            mock.patch.object(pc, "IS_WINDOWS", True),
            mock.patch.object(pc, "IS_LINUX", False),
            mock.patch.object(pc, "IS_MACOS", False),
            mock.patch.object(pc, "IS_POSIX", False),
        ):
            self.assertTrue(bool(pc.get_current_username()))
            self.assertEqual(pc.get_user_uid_gid("anyone"), (0, 0))
            self.assertEqual(pc.get_username_by_uid(0), pc.get_current_username())
            self.assertEqual(pc.get_home_dir("anyone"), Path.home())
            users = pc.iter_system_users()
            self.assertEqual(len(users), 1)
            self.assertEqual(users[0][1], Path.home())

    def test_is_pid_running_and_terminate_process_tree(self):
        self.assertTrue(pc.is_pid_running(os.getpid()))
        self.assertFalse(pc.is_pid_running(0))
        self.assertFalse(pc.is_pid_running(-1))
        self.assertFalse(pc.is_pid_running(99999999))

        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **pc.subprocess_new_group_kwargs(),
        )
        try:
            self.assertTrue(pc.is_pid_running(proc.pid))
            self.assertTrue(pc.terminate_process_tree(proc, force=False))
            proc.wait(timeout=5)
            time.sleep(0.05)
            self.assertFalse(pc.is_pid_running(proc.pid))
        finally:
            if proc.poll() is None:
                pc.terminate_process_tree(proc, force=True)
                proc.wait(timeout=3)

    def test_find_executable_and_disk_path(self):
        py = pc.find_executable(Path(sys.executable).name, extra_candidates=[Path(sys.executable)])
        self.assertIsNotNone(py)
        disk_p = pc.get_disk_usage_path(Path.home())
        self.assertTrue(Path(disk_p).exists())


if __name__ == "__main__":
    unittest.main()
