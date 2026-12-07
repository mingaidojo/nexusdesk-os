"""Unit tests for War Room sandbox fast traversal, ignore pruning, and single-flight TTL caching."""

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from core import config  # noqa: E402
from services import storage_cleaner  # noqa: E402
from services.war_room import tasks  # noqa: E402


class TestWarRoomSandboxCache(unittest.TestCase):
    def test_should_skip_sandbox_dir_prunes_venvs_and_caches(self):
        for skipped in (
            ".venv",
            ".git",
            "venv",
            "opencode_venv",
            "codex_pydeps",
            "opencode_pydeps",
            "site-packages",
            "node_modules",
            "__pycache__",
            "profile_chrome_1",
        ):
            self.assertTrue(tasks.should_skip_sandbox_dir(skipped), f"Expected skip for {skipped}")

        for kept in ("deliverables", "scratch", "claude_v9", "reports"):
            self.assertFalse(tasks.should_skip_sandbox_dir(kept), f"Expected keep for {kept}")

    def test_get_sandbox_stats_caches_and_ignores_venv_without_sync_prune(self):
        with tempfile.TemporaryDirectory() as tmp:
            sandbox = Path(tmp)
            deliv = sandbox / "deliverables"
            scratch = sandbox / "scratch"
            venv_dir = scratch / "opencode_venv"
            deliv.mkdir()
            scratch.mkdir()
            venv_dir.mkdir()

            (deliv / "dashboard.html").write_bytes(b"a" * 2048)
            (scratch / "script.py").write_bytes(b"b" * 1024)
            (venv_dir / "huge_dep.so").write_bytes(b"c" * 50000)

            tasks.invalidate_sandbox_cache("room_cache_test")
            with patch.object(tasks, "get_room_sandbox_path", return_value=sandbox), \
                 patch.object(tasks, "get_room_sandbox_settings", return_value={"quota_mb": 2048, "scratch_ttl_days": 7}), \
                 patch.object(tasks, "prune_sandbox_scratch") as mock_prune, \
                 patch.object(tasks, "_maybe_trigger_bg_scratch_prune") as mock_bg_prune:
                s1 = tasks.get_sandbox_stats("room_cache_test")
                self.assertEqual(s1["deliverables_count"], 1)
                self.assertEqual(s1["scratch_count"], 1)  # opencode_venv skipped!
                self.assertEqual(s1["deliverables_bytes"], 2048)
                self.assertEqual(s1["scratch_bytes"], 1024)
                mock_prune.assert_not_called()
                mock_bg_prune.assert_called_once()

                # Add a new file — cached call should still return old count until invalidated
                (deliv / "second.html").write_bytes(b"d" * 1024)
                s2 = tasks.get_sandbox_stats("room_cache_test")
                self.assertEqual(s2["deliverables_count"], 1)

                # After invalidation, fresh scan sees the new file
                tasks.invalidate_sandbox_cache("room_cache_test")
                s3 = tasks.get_sandbox_stats("room_cache_test")
                self.assertEqual(s3["deliverables_count"], 2)

    def test_prune_sandbox_scratch_accessed_vs_modified_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            sandbox = Path(tmp)
            scratch = sandbox / "scratch"
            scratch.mkdir()
            now = time.time()
            old_ts = now - (10 * 86400)
            recent_ts = now - (1 * 86400)

            read_recently = scratch / "read_recently.txt"
            read_recently.write_text("keep on accessed mode")
            os.utime(read_recently, (recent_ts, old_ts))

            stale_both = scratch / "stale_both.txt"
            stale_both.write_text("prune in both modes")
            os.utime(stale_both, (old_ts, old_ts))

            modified_recently_old_atime = scratch / "modified_recently.txt"
            modified_recently_old_atime.write_text("fallback to mtime protects me")
            os.utime(modified_recently_old_atime, (old_ts, recent_ts))

            # In 'accessed' mode: stale_both is pruned, read_recently & modified_recently stay
            pruned_accessed = tasks.prune_sandbox_scratch(sandbox, ttl_days=7, prune_mode="accessed")
            self.assertEqual(pruned_accessed, 1)
            self.assertFalse(stale_both.exists())
            self.assertTrue(read_recently.exists())
            self.assertTrue(modified_recently_old_atime.exists())

            # In 'modified' mode: read_recently (mtime=10d ago) IS pruned
            pruned_modified = tasks.prune_sandbox_scratch(sandbox, ttl_days=7, prune_mode="modified")
            self.assertEqual(pruned_modified, 1)
            self.assertFalse(read_recently.exists())
            self.assertTrue(modified_recently_old_atime.exists())

    def test_touch_file_atime_preserve_mtime(self):
        with tempfile.TemporaryDirectory() as tmp:
            fp = Path(tmp) / "note.txt"
            fp.write_text("hello")
            old_ts = time.time() - (9 * 86400)
            os.utime(fp, (old_ts, old_ts))
            config.touch_file_atime_preserve_mtime(fp)
            st = fp.stat()
            self.assertAlmostEqual(st.st_mtime, old_ts, delta=2.0)
            self.assertGreater(st.st_atime, time.time() - 10.0)

    def test_storage_cleaner_plan_cleanup_respects_prune_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            room_dir = root / "room_demo"
            scratch = room_dir / "scratch"
            scratch.mkdir(parents=True)
            now = time.time()
            old_ts = now - (15 * 86400)
            recent_ts = now - (1 * 86400)

            f_read = scratch / "active_read.txt"
            f_read.write_text("recently read")
            os.utime(f_read, (recent_ts, old_ts))

            with patch.object(storage_cleaner, "_list_room_dirs", return_value=[room_dir]), \
                 patch.object(storage_cleaner, "BACKUPS_DIR", root / "backups"):
                pol_accessed = dict(storage_cleaner.DEFAULT_POLICY, scratch_retention_days=7, scratch_prune_mode="accessed")
                self.assertEqual(storage_cleaner.plan_cleanup(pol_accessed), [])

                pol_modified = dict(storage_cleaner.DEFAULT_POLICY, scratch_retention_days=7, scratch_prune_mode="modified")
                cands = storage_cleaner.plan_cleanup(pol_modified)
                self.assertEqual(len(cands), 1)
                self.assertEqual(cands[0]["path"], str(f_read))

    def test_normalize_scratch_prune_mode_validation(self):
        self.assertEqual(config.normalize_scratch_prune_mode("accessed"), "accessed")
        self.assertEqual(config.normalize_scratch_prune_mode("modified"), "modified")
        self.assertEqual(config.normalize_scratch_prune_mode("invalid"), "accessed")
        with self.assertRaises(ValueError):
            config.normalize_scratch_prune_mode("invalid", strict=True)


if __name__ == "__main__":
    unittest.main()
