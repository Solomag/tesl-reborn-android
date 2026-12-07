# Update channels: stable and test

Both channels live in the main repository, `Solomag/tesl-reborn-android`:

| Channel | Branch | Manifest |
| --- | --- | --- |
| test | `android-ui-and-update-loader` | `updates/test/manifest.json` |
| stable | `main` | `updates/stable/manifest.json` |

The URLs are in `runtime/channel.json` (`channels`). Payloads are addressed by
SHA-256 in `updates/payloads/`; only those a channel manifest or a live feed
names are kept, publishing removes the rest (Git history has them; see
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

## Publishing a patch (GitHub Actions)

Patches are signed and published by the **Publish patch** workflow
(`.github/workflows/publish-patch.yml`); the release key lives only in the
`release` environment of the repository, as the secret `CORE_SIGNING_KEY`.

1. On `android-ui-and-update-loader`: bump `revision` and `version` in
   `runtime/manifest.json`, `npm run build && npm test`, add the
   `## v<level>.N` entry to `CHANGELOG.md` (and `PATCH_NOTES`), commit, push.
2. *Actions → Publish patch → Run workflow*, branch **main**, channel
   **test**, patch number **N**; or from a terminal (as Claude does):
   `gh workflow run publish-patch.yml --repo Solomag/tesl-reborn-android --ref main -f channel=test -f revision=N`,
   then `gh run watch`.
3. The `verify` job (no key) checks out the tip of the test branch, rebuilds
   the core (it must equal the committed `runtime/core.js`), runs the tests
   and `tools/publish_ci.py check`: the number must be the one typed, the
   changelog must have it, and the live feed must be below it.
4. The `publish` job runs in the `release` environment (it would wait for a
   reviewer's approval if the environment had required reviewers; it has
   none, so that Claude can publish on its own). It checks out `main` (the code: `tools/`) and the verified
   test-branch commit (the data) side by side, runs `main`'s
   `tools/publish_ci.py publish --root repo` (the checks again, then the
   signature), commits `updates/` as `github-actions[bot]`, pushes to
   `android-ui-and-update-loader` and refreshes the jsDelivr mirror
   (`tools/purge_mirror.py`).

The push is plain (no force) and atomic: if a branch moved after `verify`,
the run fails, nothing is published, and it can simply be started again.
Only a failure of the last step (*Refresh the jsDelivr mirror*) comes after
the push: the patch is then published, a new run would stop at "feed
already serves revision N", and the mirror is refreshed with
`python tools/purge_mirror.py --channel <channel>` (it refreshes by
itself within 12 hours anyway).
A commit touching only `updates/` and `CHANGELOG.md` does not rebuild the
Builder; pushed with the deploy key it starts Hook Tests, pushed with
`GITHUB_TOKEN` it starts no other workflow.

**Which old payloads stay.** `publish_hook.py` alone keeps the payload its
*local* manifest named, which is not always what phones got (a manifest
rewritten but never pushed). `publish_ci.py` reads every live copy of both
channels — GitHub raw, and jsDelivr under both owners (`Solomag`,
`ssorgatem`), which may be up to 12 hours old — and keeps every payload they
name. GitHub must answer; an unreachable jsDelivr copy is only a warning.

### By hand (fallback)

With the key on the computer (`TESL_CORE_SIGNING_KEY` or
`~/.tesl-reborn/core-signing-ed25519.pem`), from the test branch:

```bash
npm run build && npm test
PYTHONPATH=tools python tools/publish_ci.py publish --channel test --revision N
git add updates/ && git commit -m "Patch N to the test channel"
git push origin HEAD:android-ui-and-update-loader
python tools/purge_mirror.py
```

`tools/publish_hook.py --revision N --version … --channel test --base-url …`
still works but keeps only the payload of the local manifest (see above).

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
  in a chat, a log or a repository secret. In GitHub it is only the
  environment secret `CORE_SIGNING_KEY` of the `release` environment, which
  runs only from `main`. It has no required reviewers, so that Claude (with
  the owner's `gh` login) can publish by itself; instead the workflow stops
  unless the repository owner started it (also for re-runs). Other
  collaborators change the channel branches only through pull requests the
  owner approves (ruleset below), so nothing reaches a feed without the
  owner. Only the
  `publish` job sees it. Every program there comes from `main`: the scripts
  and the pinned key are `main`'s, the test branch gives only files to sign,
  so a push to the test branch cannot run code next to the key. The job
  installs nothing but `tools/signing-requirements.txt` (cryptography and its
  dependencies, pinned by hash; no npm, no caches), uses actions pinned by
  commit, writes the key to an owner-only temporary file that it removes, and
  hands the push credential (deploy key or token) to the push command only. Changing `main` (the
  workflow, `tools/`) is therefore as sensitive as the key itself.
- Setting up the environment (repository admin, once): *Settings →
  Environments → New environment* `release`; no *Required reviewers* (add
  yourself there to approve each run by hand instead);
  *Deployment branches and tags → Selected branches and tags* → `main`;
  *Environment secrets → Add secret* `CORE_SIGNING_KEY` = the whole PEM file
  (`-----BEGIN PRIVATE KEY-----` … `-----END PRIVATE KEY-----`).
  `Publish patch` is started from `main` and runs `main`'s `tools/`, so the
  workflow first reaches `main` the usual way: the test branch, then a
  promotion (fast-forward) by hand.
- Pull requests for collaborators (once): *Settings → Rules → Rulesets →
  New branch ruleset* `channel branches`, enforcement *Active*; targets
  `main` and `android-ui-and-update-loader`; rules *Restrict deletions*,
  *Block force pushes*, *Require a pull request before merging* with 1
  required approval, *Dismiss stale pull request approvals when new commits
  are pushed* and *Require approval of the most recent reviewable push* (so
  a commit added after your approval needs it again); *Bypass list*, each
  *Always*: *Repository admin* (the owner and Claude push directly as
  before) and *Deploy keys* (the workflow). If the list offers no deploy
  keys, create the ruleset with the API (`bypass_actors`:
  `{"actor_type": "DeployKey", "bypass_mode": "always"}`). Check it once
  with a test-channel run. The
  workflow cannot bypass the ruleset with `GITHUB_TOKEN`, so it pushes with
  a deploy key: `ssh-keygen -t ed25519 -N "" -C publish-patch -f publish-patch`,
  then *Settings → Deploy keys → Add* `publish-patch.pub` with *Allow write
  access*, and the private file `publish-patch` as the environment secret
  `PUBLISH_DEPLOY_KEY` of `release`; delete both files afterwards. Without
  that secret the workflow pushes with `GITHUB_TOKEN`, which works only while
  no ruleset protects the branches. A deploy-key push, unlike a token push,
  starts Hook Tests on the published commit (the Builder is not rebuilt:
  its paths exclude `updates/`).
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
promotion is a fast-forward of `main` to the tested commit, without merges.

With GitHub Actions: *Publish patch*, branch **main**, channel **stable**,
patch number **N** (the one the test feed serves). `verify` checks that `main`
is an ancestor of the test branch, that the test manifest is signed with the
pinned key, that the live test feed serves that very payload, and that the
branch tip is still the build of that patch: since the commit that last
changed `updates/test/manifest.json` only `updates/` and `CHANGELOG.md` may
differ, and `runtime/manifest.json` names the same SHA-256 (otherwise `main`
would also get later, untested work). A range that changes
`.github/workflows/` is refused too: `GITHUB_TOKEN` may not move a branch
across workflow changes, so such a promotion is done once by hand.
`publish` signs the stable manifest, moves the "— Stable" mark in
`CHANGELOG.md` to `v<level>.N`, commits, pushes the test branch and `main` in
one atomic push (both move or neither), and refreshes the stable mirror.

By hand (fallback):

```bash
PYTHONPATH=tools python tools/publish_ci.py publish --channel stable --revision N
git add updates/ CHANGELOG.md   # the manifest, removed payloads, the Stable mark
git commit -m "Promote patch N to stable"
git push --atomic origin HEAD:android-ui-and-update-loader HEAD:main
python tools/purge_mirror.py --channel stable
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
