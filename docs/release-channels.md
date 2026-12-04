# Update channels: stable and test

Both channels live in the main repository, `Solomag/tesl-reborn-android`:

| Channel | Branch | Manifest |
| --- | --- | --- |
| test | `android-ui-and-update-loader` | `updates/test/manifest.json` |
| stable | `main` | `updates/stable/manifest.json` |

The URLs are in `runtime/channel.json` (`channels`). Payloads are addressed by
SHA-256 in `updates/payloads/`; only those a channel manifest names are kept,
`publish_hook.py` removes the rest (Git history has them; see
[updates/README.md](../updates/README.md)).

A Russian version is in [release-channels-ru.md](release-channels-ru.md).

## Which channel an APK gets

The Builder writes the default channel (`hookFeed`) and both URLs
(`hookChannels`) into the APK. In CI, `tools/select_channel.py` picks stable
only for `main` of the main repository; any other branch, PR, fork or local
build is test.

A phone keeps the channel it got on its first start
(`tesl-reborn-updater.json`); a new APK does not change it. It is changed in
*Game data → Update channel* (Stable / Test) and applies on the next game
start.

## Publishing to test

```bash
npm run build && npm test
python tools/publish_hook.py --revision N --version android-N-… --channel test \
  --base-url https://raw.githubusercontent.com/Solomag/tesl-reborn-android/android-ui-and-update-loader/updates
```

Bump `revision` and `version` in `runtime/manifest.json` before `npm run build`.
Commit and push to `android-ui-and-update-loader`.

### Release key

From APK level 4 the loader stages only manifests signed with the release
key whose public half `runtime/channel.json` pins (`publicKey`), and reads
feeds and payloads only under `allowedFeeds` (this repository's two channel
branches; an old `ssorgatem/…` address is first rewritten to `Solomag/…`).
The signature is the guard:
GitHub also serves commits of forks under the repository's raw address, so
the address list only keeps other hosts out. `UpdateConfig.java` holds the
same list (a test compares them). `publish_hook.py` signs with
the private key from `TESL_CORE_SIGNING_KEY` or
`~/.tesl-reborn/core-signing-ed25519.pem` and refuses any other key.

- Keep an offline backup of the private key. Without it no phone accepts a
  new patch until a new APK with a new public key is installed.
- Whoever has it can ship code to every phone: never commit it, never put it
  in CI or in a chat.
- A local inbox test (`tesl-reborn-inbox/manifest.json`) needs a signed
  manifest too: `python tools/core_signing.py sign path/to/manifest.json`.
  It is signed as an inbox test (`signedFor`), which no feed can pass on.
  Each inbox file is staged once and does not hold back releases. It stays in
  use until a newer release comes; with local updates off the release it
  replaced takes its place again (if the APK has a newer core, that one runs,
  and the test resumes when local updates are on). To stage it again, give
  it a new revision.
- A manifest whose signature the loader finds wrong is remembered by that
  exact signature (`badSignatures` in state.json): the launcher does not
  fetch it again, and a correctly signed copy of the same file still comes.
- `python tools/core_signing.py public` prints the pinned key for checking;
  `keygen` makes a new one (only for a planned key change, with a new APK).

Older loaders (APK level 3 and below) ignore the signature and keep working.

## Versions

People see one version: **v<APK level>.<revision>** for a patch (v2.288),
**Builder <APK level>.<build>** for a Builder (Builder 2.230; the build is
the CI run number). The APK level is `ApkLevel.LEVEL` / `APK_LEVEL`; it goes
up only when patches need a new APK. The updater, manifests and the Builder's
self-update still compare the plain revision and build numbers.

## What's new

Every patch updates `CHANGELOG.md` (what players notice, newest first) and
`PATCH_NOTES` in `hook/29-update-notices.ts`: one line per language that the game shows with
"Reborn update N applied". Mark changes that need a new APK.
A Builder change goes under the patch it ships with, marked **Builder:**; a
Builder that changes on its own gets a "Builder, <date>" entry (its build
number is only known once CI has built it). Promoting a patch to Stable
moves the "— Stable" mark in its heading.

## When a patch needs a new APK

Changes to the setup screens, the Java side of the game (`android-setup/`) or
the loader reach phones only with a new APK. Raise `ApkLevel.LEVEL` in
`android-setup/src/org/teslreborn/setup/ApkLevel.java` and `APK_LEVEL` in
`hook/29-update-notices.ts` together. A phone whose APK is older then shows a notice asking to
build *APK only* in the Builder and install it over the old one. Publish the
patch only after the Builder of that channel has been rebuilt by CI, so the
new APK exists when the notice appears.

## Promoting to stable

The stable manifest is committed on the test branch but points at `main`, so a
promotion is a fast-forward of `main` to the tested commit, without merges:

```bash
python tools/publish_hook.py --hook updates/payloads/<sha256>.js --revision N \
  --version android-N-… --channel stable \
  --base-url https://raw.githubusercontent.com/Solomag/tesl-reborn-android/main/updates
git add updates/   # the manifest, and payloads publish_hook.py removed
git commit -m "Promote patch N to stable"
git push origin HEAD:android-ui-and-update-loader
git push origin HEAD:main
```

A phone never goes back to a lower revision: moving from Test to Stable, it
keeps its revision until stable catches up.

## Repository moves

The test channel first lived in the fork `Solomag/tesl-reborn-android`;
patch 85 moved phones to the main repository `ssorgatem/tesl-reborn-android`.
On 26.11.2026 ssorgatem handed the repository over and it is
`Solomag/tesl-reborn-android` again. GitHub still serves the old `ssorgatem/…`
addresses (raw and jsDelivr), so installed phones keep working. The hook's
`channel-migration` section rewrites the `ssorgatem/…` test feed to
`Solomag/…` once (`updater: channel migration migrated …` in the log); the
stable feed is left alone there, since an APK from before the move would show
it as Test in its settings. An APK of level 4 moves both channels itself on
every start (`UpdateConfig.ensure`) and puts any feed outside the project back
to its built-in one. A Builder from before the move cannot update itself (it
expects `ssorgatem/…` download links and GitHub now gives `Solomag/…`): it is
downloaded again once.

## Builder updates

CI of the main repository uploads the Builder to two permanent releases:
`builder-test` (test branch, pre-release) and `builder-stable` (`main`). Each
holds `TESL-Reborn-Builder-Test.exe` (Windows) and `TESL-Reborn-Builder-Test`
(Linux), `-Stable` on stable. Builders before the rename looked only for
`TESL-Reborn-Builder(.exe)`, the transition build; every publish now removes
that asset (`tools/publish_builder.py`), so such Builders are updated by hand.
A publish never replaces a newer build with an older one. The release page
shows them as
`[Windows][Test]TESL-Reborn-Builder-Test.exe · build 7`. APKs the Builder makes
are named the same way: `TESL-Reborn-Test-build46.apk`. The build number is the CI run number. The Builder reads its channel's
release through the GitHub API: the label gives the number and `digest` the
SHA-256 computed by GitHub. Channel and number are written into the Builder
(`builder/version.json`, `tools/select_channel.py`); `tools/publish_builder.py`
uploads it.

The Builder checks on start and with *Check for updates*, asks, downloads,
verifies the SHA-256, renames itself to `*.old`, puts the new build in its
place and restarts; `*.old` is removed on the next start. A Builder not built
by the main repository's CI is a "local build" (build 0) and is not updated.
