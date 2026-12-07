#!/usr/bin/env python3
"""Publish a patch from GitHub Actions (.github/workflows/publish-patch.yml).

  check   --channel test|stable --revision N   no key: checks what would go out
  publish --channel test|stable --revision N   signs it (TESL_CORE_SIGNING_KEY)
                                               and writes updates/ (no commit)

test publishes the committed build (runtime/core.js and runtime/manifest.json);
stable promotes the patch the test feed serves. --revision is the patch the
person who started the run expects: anything else stops the run. In CI the
script runs from main and publishes the test branch's checkout (--root), so
code from the test branch never runs next to the key.

Payloads that any live feed still serves stay (publish_hook.py alone keeps
only the one its local manifest named): GitHub caches a manifest for minutes,
jsDelivr for up to 12 hours, and a phone that read such a copy downloads the
payload it names.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
import urllib.request

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

import core_signing
import publish_hook

ROOT = Path(__file__).resolve().parents[1]
RAW = re.compile(r'https://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+)')
# Phones whose stable feed still names the previous owner read its jsDelivr copy
# (tools/purge_mirror.py purges both).
LEGACY_OWNER = 'ssorgatem'
RETRY_DELAY = 10  # seconds between tries of one feed


def fetch_json(url):
    request = urllib.request.Request(url, headers={'Cache-Control': 'no-cache'})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def feeds(channels):
    """(channel, url, required) for every address a phone may read a manifest from."""
    for channel, url in sorted(channels.items()):
        yield channel, url, True
        match = RAW.fullmatch(url)
        if match:
            owner, repo, branch, path = match.groups()
            for who in dict.fromkeys((owner, LEGACY_OWNER)):
                yield channel, f'https://cdn.jsdelivr.net/gh/{who}/{repo}@{branch}/{path}', False


def live(channels, fetch=fetch_json, log=print):
    """{channel: GitHub's manifest} and the hashes of every payload served."""
    served, hashes = {}, set()
    for channel, url, required in feeds(channels):
        # Three tries: a passing outage should not cost a payload its keep.
        for attempt in range(3):
            try:
                meta = fetch(url)
                sha = meta['sha256']
                if not re.fullmatch(r'[a-f0-9]{64}', str(sha)):
                    raise ValueError('no sha256')
                break
            except Exception as error:
                failure = error
                if attempt < 2:
                    time.sleep(RETRY_DELAY)
        else:
            if required:
                raise SystemExit(f'Cannot read the live {channel} feed {url}: {failure}') from None
            log(f'warning: {url}: {failure}')
            continue
        hashes.add(sha)
        served.setdefault(channel, meta)
        log(f'{url}: revision {meta.get("revision")} {sha[:12]}')
    return served, hashes


def verify_signature(meta, public_hex):
    signed = {k: v for k, v in meta.items() if k != 'signature'}
    try:
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(public_hex)).verify(
            bytes.fromhex(meta.get('signature', '')), core_signing.signed_text(signed))
    except Exception:
        raise SystemExit('The test manifest is not signed with the pinned key') from None


def settings_of(root):
    return json.loads((root / 'runtime/channel.json').read_text(encoding='utf-8'))


def source(channel, root, settings):
    """(code, revision, version) of what this channel would publish."""
    if channel == 'test':
        meta = json.loads((root / 'runtime/manifest.json').read_text(encoding='utf-8'))
        code = (root / 'runtime/core.js').read_bytes()
        if hashlib.sha256(code).hexdigest() != meta['sha256']:
            raise SystemExit('runtime/core.js is not the build runtime/manifest.json describes (npm run build)')
    else:
        meta = json.loads((root / 'updates/test/manifest.json').read_text(encoding='utf-8'))
        verify_signature(meta, settings['publicKey'])
        code = (root / 'updates/payloads' / f'{meta["sha256"]}.js').read_bytes()
        if hashlib.sha256(code).hexdigest() != meta['sha256']:
            raise SystemExit('The test payload does not match its manifest')
        # main is fast-forwarded to this commit: it must still be the build of
        # that patch, not later work that was never in the test channel.
        built = json.loads((root / 'runtime/manifest.json').read_text(encoding='utf-8'))
        if built.get('sha256') != meta['sha256']:
            raise SystemExit(f'The test branch has moved past patch {meta["revision"]} (runtime/ is revision '
                             f'{built.get("revision")}): publish that to test first, or promote by hand')
    return code.decode('utf-8'), meta['revision'], meta['version']


def changelog_heading(text, revision):
    match = re.search(rf'^## v\d+\.{revision}\b.*$', text, re.M)
    if not match:
        raise SystemExit(f'CHANGELOG.md has no "## v<level>.{revision}" entry')
    return match


def mark_stable(text, revision):
    """Move the "— Stable" mark of CHANGELOG.md to this revision's heading."""
    text = re.sub(r'^(## v\d+\.\d+.*?) — Stable$', r'\1', text, flags=re.M)
    heading = changelog_heading(text, revision)
    return text[:heading.end()] + ' — Stable' + text[heading.end():]


def plan(channel, expected, root=ROOT, fetch=fetch_json, log=print, settings=None):
    """root: the checkout to publish from. settings: runtime/channel.json of
    this script's own checkout (main in CI), not of root, unless given."""
    settings = settings or settings_of(ROOT)
    # The checkout is data from another branch: never write through a link.
    for path in [root / 'CHANGELOG.md', root / 'updates', *(root / 'updates').rglob('*')]:
        if path.is_symlink():
            raise SystemExit(f'{path} is a symbolic link')
    code, revision, version = source(channel, root, settings)
    if revision != expected:
        raise SystemExit(f'The {channel} channel would get revision {revision}, not {expected}')
    changelog_heading((root / 'CHANGELOG.md').read_text(encoding='utf-8'), revision)
    url = settings['channels'][channel]
    suffix = f'/{channel}/manifest.json'
    if not url.endswith(suffix):
        raise SystemExit(f'runtime/channel.json: the {channel} URL does not end in {suffix}')
    served, hashes = live(settings['channels'], fetch, log)
    if revision <= served[channel]['revision']:
        raise SystemExit(f'The {channel} feed already serves revision {served[channel]["revision"]}')
    if channel == 'stable' and served['test']['sha256'] != hashlib.sha256(code.encode('utf-8')).hexdigest():
        raise SystemExit('The test feed does not serve the patch this commit would promote')
    return dict(code=code, revision=revision, version=version, base_url=url[:-len(suffix)], keep=hashes)


def write_outputs(**values):
    path = os.environ.get('GITHUB_OUTPUT')
    if path:
        with open(path, 'a', encoding='utf-8') as out:
            for key, value in values.items():
                out.write(f'{key}={value}\n')


def publish(channel, expected, root=ROOT, fetch=fetch_json, key=None, log=print, settings=None):
    p = plan(channel, expected, root, fetch, log, settings)
    manifest = publish_hook.prepare(p['code'], p['revision'], p['version'], p['base_url'], channel,
                                    root / 'updates', key=key, keep=p['keep'])
    if channel == 'stable':
        changelog = root / 'CHANGELOG.md'
        text = changelog.read_text(encoding='utf-8')
        changelog.write_text(mark_stable(text, p['revision']), encoding='utf-8', newline='\n')
    return manifest, p


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('command', choices=('check', 'publish'))
    parser.add_argument('--channel', required=True, choices=('test', 'stable'))
    parser.add_argument('--revision', required=True, type=int)
    parser.add_argument('--root', type=Path, default=ROOT,
                        help='checkout to publish from (default: this one); the pinned key and '
                             'feed addresses always come from this script\'s own checkout')
    args = parser.parse_args()
    args.root = args.root.resolve()
    if args.command == 'check':
        p = plan(args.channel, args.revision, args.root)
        sha = hashlib.sha256(p['code'].encode('utf-8')).hexdigest()
        print(f'READY: {args.channel} {p["revision"]} {p["version"]} {sha}')
    else:
        manifest, p = publish(args.channel, args.revision, args.root)
        meta = json.loads(manifest.read_text(encoding='utf-8'))
        print(f'SIGNED: {manifest} revision {meta["revision"]} {meta["sha256"]}')
        write_outputs(revision=meta['revision'], version=meta['version'], sha256=meta['sha256'])


if __name__ == '__main__':
    sys.exit(main())
