#!/usr/bin/env python3
"""Ed25519 release key for core manifests (the APK loader checks it).

  keygen               create the private key (never overwrites) and print the public key
  public               print the public key for runtime/channel.json "publicKey"
  sign MANIFEST.json   sign a local inbox test manifest in place; it is
                       signed as an inbox test, which no feed can pass on
                       as a release

The private key stays outside the repository: TESL_CORE_SIGNING_KEY, or
~/.tesl-reborn/core-signing-ed25519.pem. Losing it means a new APK with a new
public key; whoever has it can ship code to every phone, so keep a backup
offline and nowhere public.
"""
import argparse
import json
import os
from pathlib import Path
import re

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ('format', 'loaderApi', 'gameVersionCode', 'abi', 'revision', 'version', 'bytes', 'sha256')


def key_path():
    value = os.environ.get('TESL_CORE_SIGNING_KEY')
    return Path(value) if value else Path.home() / '.tesl-reborn' / 'core-signing-ed25519.pem'


def signed_text(meta):
    """The same text as signedText() in runtime/update-engine.js."""
    if not re.fullmatch(r'[a-zA-Z0-9._+\-]{1,80}', str(meta.get('version', ''))):
        raise ValueError('Invalid release version')
    # The loader signs JSON numbers as JavaScript prints them: plain integers
    # only, or the signature would never match (10.0 is "10" there).
    for k in ('loaderApi', 'gameVersionCode', 'revision', 'bytes'):
        if type(meta.get(k)) is not int or meta[k] < 0:
            raise ValueError(f'Manifest {k} must be a whole number')
    if meta.get('format') != 'tesl-reborn-hook-v1' or meta.get('abi') != 'arm64-v8a' or \
            not re.fullmatch(r'[a-f0-9]{64}', str(meta.get('sha256', ''))):
        raise ValueError('Not a core manifest')
    kind = 'tesl-reborn-core-inbox-v1' if meta.get('signedFor') == 'inbox' else 'tesl-reborn-core-v1'
    return '\n'.join([kind] + [str(meta[k]) for k in FIELDS]).encode('ascii')


def load_key(path=None):
    path = Path(path) if path else key_path()
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        raise SystemExit(f'No release signing key at {path} (set TESL_CORE_SIGNING_KEY)') from None
    key = serialization.load_pem_private_key(data, password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise SystemExit(f'{path} is not an Ed25519 key')
    return key


def public_hex(key):
    return key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw).hex()


def pinned_key():
    return json.loads((ROOT / 'runtime/channel.json').read_text(encoding='utf-8'))['publicKey']


def sign(meta, key, inbox=False):
    """Return meta with its signature; refuses a key the APK does not pin."""
    if public_hex(key) != pinned_key():
        raise SystemExit('This signing key is not the one runtime/channel.json pins')
    signed = {k: v for k, v in meta.items() if k not in ('signature', 'signedFor')}
    if inbox:
        signed['signedFor'] = 'inbox'
    signed['signature'] = key.sign(signed_text(signed)).hex()
    return signed


def keygen(path):
    if path.exists():
        raise SystemExit(f'{path} exists; not overwriting a release key')
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = Ed25519PrivateKey.generate()
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption())
    # Owner-only on POSIX (on Windows the profile folder's ACL applies).
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0), 0o600), 'wb') as out:
        out.write(pem)
    return key


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('command', choices=('keygen', 'public', 'sign'))
    parser.add_argument('manifest', nargs='?', type=Path)
    args = parser.parse_args()
    if args.command == 'keygen':
        key = keygen(key_path())
        print(f'KEY: {key_path()}')
        print(f'PUBLIC: {public_hex(key)}')
    elif args.command == 'public':
        print(public_hex(load_key()))
    else:
        if not args.manifest:
            parser.error('sign needs a manifest path')
        meta = json.loads(args.manifest.read_text(encoding='utf-8'))
        args.manifest.write_text(json.dumps(sign(meta, load_key(), inbox=True), indent=2) + '\n', encoding='utf-8', newline='\n')
        print(f'SIGNED: {args.manifest}')


if __name__ == '__main__':
    main()
