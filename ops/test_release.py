"""Run with python3 ops/test_release.py on a host with PyJWT."""
import json
import shutil
import tempfile
from pathlib import Path
from unittest.mock import patch
import unittest

import release as r

FIXTURE_FILING = "".join(["藏", "ICP备", "12345678", "号"])
OTHER_FILING = "".join(["粤", "ICP备", "87654321", "号"])
INDEX = (
    '<!doctype html><html><body><div id="app"></div>'
    '<script type="module" crossorigin src="./assets/app.js"></script>'
    "</body></html>"
)


def write_web(folder, script, index=INDEX, extra=None):
    web = folder / "web"
    shutil.rmtree(web, ignore_errors=True)
    assets = web / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    (web / "index.html").write_text(index)
    (assets / "app.js").write_text(script)
    for name, content in (extra or {}).items():
        path = web / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    return web


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        gate = patch.object(r, "verify_rendered_filing")
        self.browser_gate = gate.start()
        self.addCleanup(gate.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        links = patch.multiple(r, ROOT=self.root,
                               LIVE=self.root / "current", PREV=self.root / "previous",
                               PENDING=self.root / "pending",
                               RELEASE_CONFIG=self.root / "release-config.json",
                               SITE_CONFIG=self.root / "site-config.json")
        links.start()
        self.addCleanup(links.stop)
        self.old = self.root / "old"
        self.new = self.root / "new"
        self.old.mkdir()
        self.new.mkdir()
        r.switch(r.LIVE, self.old)

    def write_site(self, value):
        r.SITE_CONFIG.write_text(json.dumps(value))

    def write_release(self, value):
        r.RELEASE_CONFIG.write_text(json.dumps(value))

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
        self.assertEqual(r.LIVE.resolve(), self.old.resolve())
        self.assertFalse(r.PENDING.is_symlink())

    def test_recover_interrupted_switch(self):
        r.switch(r.PENDING, self.old)
        r.switch(r.LIVE, self.new)
        with patch.object(r, "restart") as restart:
            r.recover()
            restart.assert_called_once_with(self.old)
        self.assertEqual(r.LIVE.resolve(), self.old.resolve())

    def test_block_before_switch_on_browser_failure(self):
        self.browser_gate.side_effect = RuntimeError("footer not visible")
        with self.assertRaises(RuntimeError):
            r.activate(self.new)
        self.assertEqual(r.LIVE.resolve(), self.old.resolve())
        self.assertFalse(r.PENDING.is_symlink())

    def test_success_and_manual_rollback(self):
        with patch.object(r, "restart"):
            r.activate(self.new)
            self.assertEqual(r.PREV.resolve(), self.old.resolve())
            r.activate(r.PREV.resolve())
            self.assertEqual(r.LIVE.resolve(), self.old.resolve())
            self.assertEqual(r.PREV.resolve(), self.new.resolve())

    def test_site_filing_accepts_valid_and_rejects_missing_blank_invalid_placeholder(self):
        with self.assertRaises(RuntimeError):
            r.site_filing()
        for value in ({"icp": ""}, {"icp": "   "}, {"icp": "not-a-filing"},
                      {"icp": "".join(["京", "ICP备", "00000000", "号"])},
                      {"icp": FIXTURE_FILING, "secret": "x"},
                      {"inside": FIXTURE_FILING}, ["icp"], {"icp": FIXTURE_FILING + "\n#"}):
            self.write_site(value)
            with self.assertRaises(RuntimeError, msg=str(value)):
                r.site_filing()
        r.SITE_CONFIG.write_text("{")
        with self.assertRaises(RuntimeError):
            r.site_filing()
        self.write_site({"icp": "  " + FIXTURE_FILING + "\n"})
        self.assertEqual(r.site_filing(), FIXTURE_FILING)

    def test_release_settings_requires_complete_private_config(self):
        with self.assertRaises(RuntimeError):
            r.release_settings()
        valid = dict(repository="owner/repo", repository_id="123456",
                     ref="refs/heads/main", workflow_path=".github/workflows/deploy.yml",
                     site_host="arg.example.com")
        for key in valid:
            broken = dict(valid)
            broken[key] = ""
            self.write_release(broken)
            with self.assertRaises(RuntimeError, msg=key):
                r.release_settings()
        broken = dict(valid, extra="x")
        self.write_release(broken)
        with self.assertRaises(RuntimeError):
            r.release_settings()
        broken = dict(valid, site_host="bad host\n")
        self.write_release(broken)
        with self.assertRaises(RuntimeError):
            r.release_settings()
        self.write_release(valid)
        self.assertEqual(r.release_settings(), valid)

    def test_verify_web_filing_blocks_missing_unexpected_comment_and_unreferenced(self):
        self.write_site({"icp": FIXTURE_FILING})
        write_web(self.new, f'const filing = "{FIXTURE_FILING}";')
        r.verify_web_filing(self.new)

        write_web(self.new, 'import("./chunk.js");',
                  extra={"assets/chunk.js": f'const filing = "{FIXTURE_FILING}";'})
        r.verify_web_filing(self.new)

        write_web(
            self.new,
            f'const quote=/["\']/; // comment "unterminated\nconst filing = "{FIXTURE_FILING}";',
        )
        r.verify_web_filing(self.new)

        write_web(self.new, f'// {FIXTURE_FILING}\nconsole.log(1);')
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

        write_web(self.new, 'console.log(1);',
                  extra={"assets/unused.js": f'const filing = "{FIXTURE_FILING}";'})
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

        write_web(self.new, f'const filing = "{FIXTURE_FILING}";',
                  index='<html><body><div id="app"></div></body></html>',
                  extra={"assets/unused.js": f'// {FIXTURE_FILING}'})
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

        write_web(self.new, "", index='',
                  extra={"unused.js": f'// {FIXTURE_FILING}'})
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

        write_web(self.new, f'const filing = "{FIXTURE_FILING}";"{OTHER_FILING}";')
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

        write_web(self.new, 'import("./missing.js");')
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

        write_web(self.new, f'const filing = "{FIXTURE_FILING}";')
        self.write_site({"icp": ""})
        with self.assertRaises(RuntimeError):
            r.verify_web_filing(self.new)

    def test_served_files_requires_all_reachable_assets_and_fresh_cache(self):
        self.write_site({"icp": FIXTURE_FILING})
        script = f'import("./chunk.js");const filing = "{FIXTURE_FILING}";'
        chunk = f'export const label = "{FIXTURE_FILING}";'
        write_web(self.new, script, extra={"assets/chunk.js": chunk})
        index = INDEX.encode()
        served = {
            "/": index,
            "/assets/app.js": script.encode(),
            "/assets/chunk.js": chunk.encode(),
        }
        r.served_files(self.new, lambda path: served[path], FIXTURE_FILING)

        stale_chunk = dict(served)
        stale_chunk["/assets/chunk.js"] = b"old cached bundle"
        with self.assertRaises(RuntimeError):
            r.served_files(self.new, lambda path: stale_chunk[path], FIXTURE_FILING)

        stale_index = dict(served)
        stale_index["/"] = b"old cached index"
        with self.assertRaises(RuntimeError):
            r.served_files(self.new, lambda path: stale_index[path], FIXTURE_FILING)

        write_web(self.new, f'const filing = "{FIXTURE_FILING}";',
                  extra={"assets/chunk.js": 'const filing = "";'})
        no_filing_chunk = {
            "/": index,
            "/assets/app.js": f'const filing = "{FIXTURE_FILING}";'.encode(),
            "/assets/chunk.js": b'const filing = "";',
        }
        r.served_files(self.new, lambda path: no_filing_chunk[path], FIXTURE_FILING)

        write_web(self.new, f'// {FIXTURE_FILING}\nconsole.log(1);')
        comment_only = {
            "/": index,
            "/assets/app.js": f'// {FIXTURE_FILING}\nconsole.log(1);'.encode(),
        }
        with self.assertRaises(RuntimeError):
            r.served_files(self.new, lambda path: comment_only[path], FIXTURE_FILING)

    def test_changed_bundle_is_rejected_before_build(self):
        sha = "a" * 40
        (self.root / "approved-commit").write_text(sha)
        (self.root / "approved-bundle").write_text(sha + " " + "b" * 64)
        package = self.root / "source.tar.gz"
        package.write_bytes(b"replaced after approval")
        with patch.object(r, "build") as build, patch.object(r, "site_filing"), \
                patch.object(r, "release_settings"), patch.object(r.signal, "signal"), \
                patch.object(r.signal, "alarm"), patch.object(r.shutil, "disk_usage") as disk:
            disk.return_value.free = 10**11
            with self.assertRaisesRegex(RuntimeError, "Digest mismatch"):
                r.deploy_local(package, sha)
            build.assert_not_called()

    def test_local_deployment_binds_approval_to_bundle(self):
        sha, digest = "a" * 40, "b" * 64
        (self.root / "approved-commit").write_text(sha)
        approval = self.root / "approved-bundle"
        with patch.object(r, "publish") as publish:
            for value in ("", sha, "c" * 40 + " " + digest, sha + " " + "z" * 64):
                approval.write_text(value)
                with self.assertRaises(RuntimeError):
                    r.deploy_local("bundle", sha)
            publish.assert_not_called()
            approval.write_text(sha + " " + digest)
            r.deploy_local("bundle", sha)
            publish.assert_called_once_with(sha, 1, digest, bundle_path="bundle")

    def test_approved_commit_and_migration_guards(self):
        sha = "a" * 40
        with self.assertRaises(RuntimeError):
            r.approved_revision(sha)
        (self.root / "approved-commit").write_text("b" * 40)
        with self.assertRaises(RuntimeError):
            r.approved_revision(sha)
        (self.root / "approved-commit").write_text(sha + "\n")
        r.approved_revision(sha)

        before = {"001.sql": "one"}
        after = {"001.sql": "one", "002.sql": "two"}
        with self.assertRaises(RuntimeError):
            r.migrate_guard({"001.sql": "one"}, {"001.sql": "changed"}, sha)
        with self.assertRaises(RuntimeError):
            r.migrate_guard(before, after, sha)
        (self.root / "approved-migrations").write_text(sha)
        with patch.object(r, "run") as run:
            r.migrate_guard(before, after, sha)
            run.assert_called()
        self.assertTrue((self.root / f"backup-{sha}.dump").exists())


if __name__ == "__main__":
    unittest.main()
