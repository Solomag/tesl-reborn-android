"""Refresh jsDelivr's copy of a published channel manifest (run after the push).

Phones that cannot reach GitHub (mainland China) read the jsDelivr mirror,
which keeps a branch file for up to 12 hours. Patch files are named by their
sha256 and never change, so only the manifest needs a purge.

  python tools/purge_mirror.py                     # test channel
  python tools/purge_mirror.py --branch main --channel stable
"""
import argparse
import json
import time
import urllib.request
from pathlib import Path

REPO = 'Solomag/tesl-reborn-android'
LEGACY_REPO = 'ssorgatem/tesl-reborn-android'
BRANCHES = {'test': 'android-ui-and-update-loader', 'stable': 'main'}
ROOT = Path(__file__).resolve().parents[1]


def fetch_revision(url):
    try:
        with urllib.request.urlopen(url, timeout=60) as response:
            return json.load(response).get('revision')
    except Exception as error:
        return f'error: {error}'


def wait_for(label, url, revision, seconds):
    deadline = time.time() + seconds
    while True:
        seen = fetch_revision(url)
        if seen == revision or time.time() > deadline:
            print(f'{label} serves revision {seen}')
            return seen == revision
        time.sleep(15)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--channel', default='test', choices=('test', 'stable'))
    # The channel's own branch unless given: "--channel stable" alone used to
    # wait for and purge the test branch's copy, which no phone reads.
    parser.add_argument('--branch')
    parser.add_argument('--root', type=Path, default=ROOT, help='checkout holding the published manifest')
    args = parser.parse_args()
    args.branch = args.branch or BRANCHES[args.channel]
    revision = json.loads((args.root / 'updates' / args.channel / 'manifest.json').read_text(encoding='utf-8'))['revision']
    # A purge before GitHub serves the new commit re-caches the old file, and
    # jsDelivr then refuses further purges of the path for about an hour.
    if not wait_for('GitHub', f'https://raw.githubusercontent.com/{REPO}/{args.branch}/updates/{args.channel}/manifest.json', revision, 600):
        raise SystemExit('GitHub does not serve the local manifest yet (pushed?); not purging')
    path = f'gh/{REPO}@{args.branch}/updates/{args.channel}/manifest.json'
    purge(path)
    # Phones whose feed still names the previous owner (stable is not moved,
    # hook/31-errors-and-updater.ts) read that copy of the mirror.
    legacy = f'gh/{LEGACY_REPO}@{args.branch}/updates/{args.channel}/manifest.json'
    try:
        with urllib.request.urlopen(f'https://purge.jsdelivr.net/{legacy}', timeout=60) as response:
            print(f'purge {legacy}: {json.dumps(json.load(response).get("paths"))[:300]}')
    except Exception as error:
        print(f'purge {legacy}: {error}')
    # One purge is not always enough: on 15.12 (patch 333) cdn.jsdelivr.net kept
    # serving the previous revision after a successful purge, while its other
    # hosts had the new one. Purge again while it is stale, then say so loudly.
    for attempt in range(PURGE_RETRIES + 1):
        if wait_for('jsDelivr', f'https://cdn.jsdelivr.net/{path}', revision, 180):
            return
        if attempt < PURGE_RETRIES:
            purge(path)
    print(f'::warning::jsDelivr still serves the old manifest for {path}; '
          'purge it by hand (https://purge.jsdelivr.net/...) or it refreshes by itself within 12 hours')


PURGE_RETRIES = 2


def purge(path):
    try:
        with urllib.request.urlopen(f'https://purge.jsdelivr.net/{path}', timeout=60) as response:
            result = json.load(response)
        print(f'purge {path}: {json.dumps(result.get("paths", result))[:300]}')
    except Exception as error:
        print(f'purge {path}: {error}')

if __name__ == '__main__':
    main()
