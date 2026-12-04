import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from apk_tools import HOOK_ENTRY, repack, verify_classic_zip
from publish_hook import prepare
import core_signing
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

# A fixed test key (seed 1..32): Ed25519 is deterministic, so tests/updater.cjs
# checks the very same signature against the loader's signedText().
TEST_KEY = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
SIGNED_META = dict(schema=1, format='tesl-reborn-hook-v1', loaderApi=1, gameVersionCode=11009,
                   abi='arm64-v8a', revision=7, version='test-7', bytes=10, sha256='ab' * 32)
SIGNATURE = ('dc5847d95dffeb0449c0071144030b9e3cbc270ac878f02d913b23ca750bcb45eb2a7da1fffeba8d077c740e0e72cbc86d101de71949e3e633565a577eb2e500')


def setUpModule():
    global _pinned, _load
    _pinned, _load = core_signing.pinned_key, core_signing.load_key
    core_signing.pinned_key = lambda: core_signing.public_hex(TEST_KEY)
    core_signing.load_key = lambda path=None: TEST_KEY


def tearDownModule():
    core_signing.pinned_key, core_signing.load_key = _pinned, _load


class SigningTest(unittest.TestCase):
    def test_signature_matches_the_loader_fixture(self):
        self.assertEqual(core_signing.sign(SIGNED_META, TEST_KEY)['signature'], SIGNATURE)

    def test_published_manifest_is_signed(self):
        code = '// TESL-REBORN-ANDROID-CORE v1\nglobalThis.TeslRebornUpdater.ready();'
        with tempfile.TemporaryDirectory() as tmp:
            meta = json.loads(prepare(code, 3, 't3', 'https://example.com/u', 'test', Path(tmp)).read_text())
        signature = bytes.fromhex(meta.pop('signature'))
        TEST_KEY.public_key().verify(signature, core_signing.signed_text(meta))

    def test_inbox_signature_is_not_a_release_signature(self):
        signed = core_signing.sign(SIGNED_META, TEST_KEY, inbox=True)
        self.assertEqual(signed['signedFor'], 'inbox')
        self.assertNotEqual(signed['signature'], SIGNATURE)
        release = {k: v for k, v in signed.items() if k not in ('signature', 'signedFor')}
        with self.assertRaises(Exception):
            TEST_KEY.public_key().verify(bytes.fromhex(signed['signature']), core_signing.signed_text(release))
        # Re-signing a test manifest as a release drops the inbox mark.
        self.assertNotIn('signedFor', core_signing.sign(signed, TEST_KEY))

    def test_refuses_numbers_the_loader_would_print_differently(self):
        for key, value in (('bytes', 10.0), ('revision', '7'), ('revision', True)):
            with self.assertRaises(ValueError):
                core_signing.sign({**SIGNED_META, key: value}, TEST_KEY)

    def test_refuses_a_key_the_apk_does_not_pin(self):
        with self.assertRaises(SystemExit):
            core_signing.sign(SIGNED_META, Ed25519PrivateKey.generate())


class PublishedBuildTest(unittest.TestCase):
    def test_reads_the_build_of_the_named_asset(self):
        from publish_builder import label, published_build
        name = 'TESL-Reborn-Builder-Test.exe'
        assets = [{'name': 'TESL-Reborn-Builder-Test', 'label': '[Linux]TESL-Reborn-Builder-Test · Builder 3.250 (build 250)'},
                  {'name': name, 'label': label(Path(name), 239, True, 3)}]
        self.assertEqual(published_build(assets, name), 239)
        self.assertEqual(published_build(assets, 'missing.exe'), 0)
        self.assertEqual(published_build(None, name), 0)


class PublishingTest(unittest.TestCase):
    def test_channel_hash_and_monotonic_revision(self):
        code = '// TESL-REBORN-ANDROID-CORE v1\nglobalThis.TeslRebornUpdater.ready();'
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = prepare(code, 24, 'test-24', 'https://raw.githubusercontent.com/owner/repo/branch/updates', 'test', root)
            meta = json.loads(path.read_text())
            self.assertEqual(meta['sha256'], hashlib.sha256(code.encode()).hexdigest())
            self.assertEqual((root / 'payloads' / (meta['sha256'] + '.js')).read_text(), code)
            self.assertTrue(meta['url'].endswith('/payloads/' + meta['sha256'] + '.js'))
            with self.assertRaisesRegex(ValueError, 'increase'):
                prepare(code, 24, 'test-24', 'https://example.com/updates', 'test', root)
            prepare(code, 25, 'test-25', 'https://example.com/updates', 'test', root)
            with self.assertRaisesRegex(ValueError, 'HTTPS'):
                prepare(code, 26, 'test-26', 'http://example.com/updates', 'test', root)
            with self.assertRaisesRegex(ValueError, 'HTTPS'):
                prepare(code, 26, 'test-26', 'https://example.com/updates/./x', 'test', root)

    def test_unreferenced_payloads_are_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            base = 'https://example.com/updates'
            core = lambda tag: f'// TESL-REBORN-ANDROID-CORE v1\nglobalThis.TeslRebornUpdater.ready(); // {tag}'
            stable = json.loads(prepare(core('stable 1'), 1, 's1', base, 'stable', root).read_text())['sha256']
            old = json.loads(prepare(core('test 1'), 1, 't1', base, 'test', root).read_text())['sha256']
            new = json.loads(prepare(core('test 2'), 2, 't2', base, 'test', root).read_text())['sha256']
            left = {p.stem for p in (root / 'payloads').glob('*.js')}
            # Cached copies of the old manifest still point at the replaced one.
            self.assertEqual(left, {stable, old, new}, 'the just-replaced test payload stays one release')
            newest = json.loads(prepare(core('test 3'), 3, 't3', base, 'test', root).read_text())['sha256']
            left = {p.stem for p in (root / 'payloads').glob('*.js')}
            self.assertEqual(left, {stable, new, newest}, 'the one before it goes, stable stays')
            self.assertNotIn(old, left)

    def test_repacker_keeps_cache_and_offsets(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source, output = root / 'old.apk', root / 'new.apk'
            with zipfile.ZipFile(source, 'w') as archive:
                archive.writestr('lib/arm64-v8a/libmain.so', b'native library placeholder')
                archive.writestr('assets/tesl-payload/UnityCache/Shared/example/hash/__data', b'cache')
                archive.writestr(HOOK_ENTRY, b'old hook')
                archive.writestr('assets/tesl-reborn/emojis/people.json', b'old definitions')
                archive.writestr('META-INF/CERT.SF', b'old signature')
            with zipfile.ZipFile(source) as archive:
                offset = archive.getinfo('lib/arm64-v8a/libmain.so').header_offset
            with contextlib.redirect_stdout(io.StringIO()):
                repack(source, output, b'new hook', {'assets/tesl-reborn/emojis/people.json': b'new definitions'})
            verify_classic_zip(output)
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(archive.getinfo('lib/arm64-v8a/libmain.so').header_offset, offset)
                self.assertEqual(archive.read(HOOK_ENTRY), b'new hook')
                self.assertEqual(archive.read('assets/tesl-payload/UnityCache/Shared/example/hash/__data'), b'cache')
                self.assertEqual(archive.getinfo('assets/tesl-reborn/emojis/people.json').compress_type, zipfile.ZIP_STORED)
                self.assertEqual(archive.namelist().count('assets/tesl-reborn/emojis/people.json'), 1)
                self.assertNotIn('META-INF/CERT.SF', archive.namelist())
            with zipfile.ZipFile(source) as archive:
                self.assertEqual(archive.read(HOOK_ENTRY), b'old hook')


if __name__ == '__main__':
    unittest.main()
