"""Run with python3 ops/test_release.py on a host with PyJWT."""
import tempfile
from pathlib import Path
from unittest.mock import patch
import unittest

import release as r


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        links = patch.multiple(r, LIVE=root / "current", PREV=root / "previous",
                               PENDING=root / "pending")
        links.start()
        self.addCleanup(links.stop)
        self.old = root / "old"
        self.new = root / "new"
        self.old.mkdir()
        self.new.mkdir()
        r.switch(r.LIVE, self.old)

    def test_bad_release_restores_both_targets(self):
        seen = []

        def restart(target):
            seen.append(r.LIVE.resolve())
            if target == self.new:
                raise RuntimeError("health check failed")

        with patch.object(r, "restart", restart):
            with self.assertRaises(RuntimeError):
                r.activate(self.new)
        self.assertEqual(seen, [self.new, self.old])
        self.assertEqual(r.LIVE.resolve(), self.old)
        self.assertFalse(r.PENDING.is_symlink())

    def test_recover_interrupted_switch(self):
        r.switch(r.PENDING, self.old)
        r.switch(r.LIVE, self.new)
        with patch.object(r, "restart") as restart:
            r.recover()
            restart.assert_called_once_with(self.old)
        self.assertEqual(r.LIVE.resolve(), self.old)

    def test_success_and_manual_rollback(self):
        with patch.object(r, "restart"):
            r.activate(self.new)
            self.assertEqual(r.PREV.resolve(), self.old)
            r.activate(r.PREV.resolve())
            self.assertEqual(r.LIVE.resolve(), self.old)
            self.assertEqual(r.PREV.resolve(), self.new)


if __name__ == "__main__":
    unittest.main()
