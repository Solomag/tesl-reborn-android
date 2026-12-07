import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import core_signing
import publish_ci
from publish_hook import prepare
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

# The fixed release test key of test_publish_and_apk.py (seed 1..32).
TEST_KEY = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
REPO = 'https://raw.githubusercontent.com/Solomag/tesl-reborn-android'
CHANNELS = {'test': f'{REPO}/android-ui-and-update-loader/updates/test/manifest.json',
            'stable': f'{REPO}/main/updates/stable/manifest.json'}
CHANGELOG = '# What\'s new\n\n## v4.12\n\n- new\n\n## v4.11\n\n- tested\n\n## v4.10 — new APK — Stable\n\n- old\n'


def core(tag):
    return f'// TESL-REBORN-ANDROID-CORE v1\nglobalThis.TeslRebornUpdater.ready(); // {tag}'


def sha(code):
    return hashlib.sha256(code.encode()).hexdigest()


def setUpModule():
    global _pinned
    _pinned = core_signing.pinned_key
    core_signing.pinned_key = lambda: core_signing.public_hex(TEST_KEY)
    publish_ci.RETRY_DELAY = 0


def tearDownModule():
    core_signing.pinned_key = _pinned


class Repo:
    """A checkout of the test branch: stable 10, test 11 published; the
    local test manifest already names an unpushed 11 (the known trap)."""

    def __init__(self, root):
        self.root = root
        (root / 'runtime').mkdir()
        (root / 'runtime/channel.json').write_text(json.dumps(
            {'channels': CHANNELS, 'publicKey': core_signing.public_hex(TEST_KEY)}))
        (root / 'CHANGELOG.md').write_text(CHANGELOG, encoding='utf-8', newline='\n')
        updates = root / 'updates'
        base = lambda branch: f'{REPO}/{branch}/updates'
        self.stable = json.loads(prepare(core('s10'), 10, 'r10', base('main'), 'stable', updates, key=TEST_KEY).read_text())
        self.served = json.loads(prepare(core('t11 served'), 11, 'r11', base('android-ui-and-update-loader'), 'test', updates, key=TEST_KEY).read_text())
        # Another run rewrote the local manifest without pushing it.
        (updates / 'test/manifest.json').unlink()
        self.local = json.loads(prepare(core('t11 local'), 11, 'r11b', base('android-ui-and-update-loader'), 'test', updates, key=TEST_KEY, keep={self.served['sha256']}).read_text())
        self.mirror = core('t9 on jsDelivr')
        (updates / 'payloads' / f'{sha(self.mirror)}.js').write_text(self.mirror, newline='\n')
        self.build(12)
        self.feeds = {CHANNELS['test']: self.served, CHANNELS['stable']: self.stable,
                      'https://cdn.jsdelivr.net/gh/Solomag/tesl-reborn-android@android-ui-and-update-loader/updates/test/manifest.json':
                          {**self.served, 'revision': 9, 'sha256': sha(self.mirror)}}

    def build(self, revision):
        code = core(f'build {revision}')
        (self.root / 'runtime/core.js').write_text(code, newline='\n')
        (self.root / 'runtime/manifest.json').write_text(json.dumps(
            {'revision': revision, 'version': f'android-{revision}', 'sha256': sha(code)}))
        return code

    def fetch(self, url):
        if url not in self.feeds:
            raise OSError('404')
        return self.feeds[url]

    def payloads(self):
        return {p.stem for p in (self.root / 'updates/payloads').glob('*.js')}

    def manifest(self, channel):
        return json.loads((self.root / 'updates' / channel / 'manifest.json').read_text())


def quiet(*_):
    pass


class PublishCiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Repo(Path(self.tmp.name))

    def tearDown(self):
        self.tmp.cleanup()

    def publish(self, channel, revision):
        return publish_ci.publish(channel, revision, self.repo.root, self.repo.fetch, key=TEST_KEY, log=quiet,
                                  settings=publish_ci.settings_of(self.repo.root))

    def test_mirrors_of_both_owners_are_read(self):
        urls = [url for _, url, _ in publish_ci.feeds(CHANNELS)]
        self.assertIn('https://cdn.jsdelivr.net/gh/Solomag/tesl-reborn-android@main/updates/stable/manifest.json', urls)
        self.assertIn('https://cdn.jsdelivr.net/gh/ssorgatem/tesl-reborn-android@main/updates/stable/manifest.json', urls)
        self.assertEqual([r for _, _, r in publish_ci.feeds(CHANNELS)].count(True), 2, 'only GitHub is required')

    def test_test_release_keeps_what_the_feeds_serve(self):
        manifest, _ = self.publish('test', 12)
        meta = json.loads(manifest.read_text())
        self.assertEqual((meta['revision'], meta['version']), (12, 'android-12'))
        self.assertTrue(meta['url'].startswith(f'{REPO}/android-ui-and-update-loader/updates/payloads/'))
        signature = bytes.fromhex(meta.pop('signature'))
        TEST_KEY.public_key().verify(signature, core_signing.signed_text(meta))
        repo = self.repo
        # publish_hook.py alone would keep only the local 11 and drop the
        # served one and the one jsDelivr still has.
        self.assertEqual(repo.payloads(), {meta['sha256'], repo.local['sha256'], repo.served['sha256'],
                                           sha(repo.mirror), repo.stable['sha256']})
        self.assertEqual((repo.root / 'CHANGELOG.md').read_text(encoding='utf-8'), CHANGELOG)

    def test_refuses_an_unexpected_or_already_served_revision(self):
        with self.assertRaisesRegex(SystemExit, 'revision 12, not 13'):
            self.publish('test', 13)
        self.repo.build(11)
        with self.assertRaisesRegex(SystemExit, 'already serves revision 11'):
            self.publish('test', 11)

    def test_refuses_a_stale_build_or_a_missing_changelog_entry(self):
        (self.repo.root / 'runtime/core.js').write_text('edited', newline='\n')
        with self.assertRaisesRegex(SystemExit, 'npm run build'):
            self.publish('test', 12)
        self.repo.build(13)
        with self.assertRaisesRegex(SystemExit, 'CHANGELOG'):
            self.publish('test', 13)

    def test_github_must_answer_jsdelivr_may_not(self):
        del self.repo.feeds[CHANNELS['stable']]
        with self.assertRaisesRegex(SystemExit, 'live stable feed'):
            self.publish('test', 12)
        self.repo.feeds[CHANNELS['stable']] = self.repo.stable
        warnings = []
        publish_ci.live(CHANNELS, self.repo.fetch, warnings.append)
        self.assertTrue(any(w.startswith('warning: https://cdn.jsdelivr.net/gh/ssorgatem/') for w in warnings))

    def test_stable_promotes_the_served_test_patch(self):
        repo = self.repo
        # The checkout names what the test feed serves (the usual case).
        (repo.root / 'updates/test/manifest.json').write_text(json.dumps(repo.served), newline='\n')
        with self.assertRaisesRegex(SystemExit, 'moved past patch 11'):
            self.publish('stable', 11)
        (repo.root / 'runtime/manifest.json').write_text(json.dumps(
            {'revision': 11, 'version': 'r11', 'sha256': repo.served['sha256']}), newline='\n')
        manifest, _ = self.publish('stable', 11)
        meta = repo.manifest('stable')
        self.assertEqual((meta['revision'], meta['sha256']), (11, repo.served['sha256']))
        self.assertTrue(meta['url'].startswith(f'{REPO}/main/updates/payloads/'))
        self.assertIn(repo.stable['sha256'], repo.payloads(), 'the replaced stable payload stays one release')
        self.assertIn(sha(repo.mirror), repo.payloads(), 'what jsDelivr still serves stays')
        changelog = (repo.root / 'CHANGELOG.md').read_text(encoding='utf-8')
        self.assertEqual(changelog, CHANGELOG.replace('## v4.11\n', '## v4.11 — Stable\n').replace(' — new APK — Stable', ' — new APK'))

    def test_stable_refuses_what_the_test_feed_does_not_serve(self):
        # The checkout's test manifest (unpushed 11) is not what phones got.
        (self.repo.root / 'runtime/manifest.json').write_text(json.dumps(
            {'revision': 11, 'version': 'r11b', 'sha256': self.repo.local['sha256']}), newline='\n')
        with self.assertRaisesRegex(SystemExit, 'test feed does not serve'):
            self.publish('stable', 11)

    def test_stable_refuses_an_unsigned_test_manifest(self):
        repo = self.repo
        forged = {**repo.served, 'signature': core_signing.sign({**repo.served, 'revision': 99}, TEST_KEY)['signature']}
        (repo.root / 'updates/test/manifest.json').write_text(json.dumps(forged), newline='\n')
        with self.assertRaisesRegex(SystemExit, 'not signed'):
            self.publish('stable', 11)


class WorkflowTest(unittest.TestCase):
    def test_only_the_release_job_sees_the_key(self):
        text = (Path(__file__).resolve().parents[1] / '.github/workflows/publish-patch.yml').read_text(encoding='utf-8')
        verify, publish = text.split('\n  publish:\n')
        self.assertIn('--atomic', publish, 'stable moves both branches or neither')
        self.assertIn('--require-hashes', publish)
        self.assertIn('github.triggering_actor != github.repository_owner', verify, 'only the owner publishes')
        self.assertIn('StrictHostKeyChecking=yes', publish)
        self.assertIn("if: github.ref == 'refs/heads/main'", publish)
        self.assertIn('ref: ${{ github.sha }}\n          path: ci\n', publish, "main's tools")
        self.assertEqual(publish.count('persist-credentials: false'), 2, 'no token left in either checkout')
        self.assertIn('PYTHONPATH=ci/tools python ci/tools/publish_ci.py publish', publish)
        self.assertNotIn('cache: npm', verify, 'test-branch code fills no cache')
        self.assertNotRegex(publish, r'uses: [^@]+@v\d', 'actions next to the key are pinned by commit')
        self.assertNotIn('secrets.', verify)
        self.assertIn('environment: release', publish)
        self.assertIn('secrets.CORE_SIGNING_KEY', publish)
        for step in ('npm ci', 'npm run', 'npm test', 'setup-node', 'cache:'):
            self.assertNotIn(step, publish, 'no npm packages or caches next to the key')
        self.assertNotIn('--force', text)
        self.assertIn('workflow_dispatch', text)
        self.assertNotIn('\n  push:', text)


if __name__ == '__main__':
    unittest.main()
