# What's new

Changes players notice, newest first. **Patches** arrive in the game by
themselves; a change marked **new APK** needs *APK only* built in the Builder
and installed over the old one (your game data stays). Test gets a patch
first; Stable gets it after testing. **Builder** changes are marked so; a
Builder that only changed itself gets its own entry, by date. The Builder
offers its update when started.

**Versions.** A patch is *v2.288*: the first number is the APK level (it
goes up when a new APK is needed), the second the patch. A Builder is
*Builder 2.230*: the level of the APKs it makes, then its build.

## Builder, 30 December 2026

- **Builder:** the download is current again. Since 27 December new Builders
  were not published, so APKs built with the downloaded one lacked the
  exact-place identity check of v4.350.
- **Builder:** in APKs it builds, the setup screen and the game's start screen
  can no longer keep sending you back to each other.

## v4.351 — Stable

- **Fixed: the game could load forever, for example after a match.** The server
  identity check added in the recent security patches could be cut off half-way
  while Android was running it, and the connection it was checking then hung.
  The check now lets Android finish its own work. If the check ever fails again,
  the log a report carries says at which step and how often. No new APK needed.

## v4.350 — new APK

- **Security: the server identity check is now guaranteed in place before the
  first connection on every device.** The check is now installed at the exact
  place in the game that accepted any certificate, which does not depend on when
  the game registers the relevant code at launch. So even on a device where the
  earlier install could have been a moment late, the very first request of a cold
  start is verified. This closes the last theoretical startup gap. The new APK
  keeps this exact-place install correct across future game updates; the patch
  alone already applies it on the current game. Nothing changes in how you play.

## v4.349

- **Security: the identity check now reaches its trust store the same way on
  every device.** A reliability improvement to the recent security update: the
  check finds the system's certificate store through a more robust path, so it
  is ready before the first connection even on devices where the previous
  lookup could come up empty. Nothing changes in how you play.

## v4.348

- **Security: the server identity check now covers the very first moments of
  launch.** The check is installed the instant the game starts and is ready
  before the first connection, so even the earliest requests a cold start makes
  — loading settings and the automatic sign-in — are verified, not just the
  ones later on. This closes the brief startup gap the earlier version still
  left open.

## v4.346

- **Security: the game now checks the server's identity on every connection.**
  Until now the client accepted any TLS certificate, so anyone able to sit
  between your phone and the server on an untrusted network (for example a
  hostile Wi-Fi) could have read your login and session or altered replies.
  The connection is now verified against Android's own trusted authorities and
  the server's name, the way a browser does, and a forged certificate is
  refused. Connections to the real servers are unaffected. Verified on a phone
  (report-only first, then enforcing); no visible change for you.

## v4.343 (test)

- Fixes the start-up fault the recent test builds were chasing: the
  certificate check was calling one Android function by the wrong slot, so
  it could never finish setting up. Corrected, the check should now build
  cleanly on the phone. Still measuring only — no connection is refused and
  nothing you see changes — pending confirmation.

## v4.342 (test)

- Internal diagnostic test build that pinpoints exactly which step of the
  certificate check needs adjusting on the phone. Still measuring only — no
  connection is refused and nothing you see changes.

## v4.341 (test)

- Fixes the start-up problem the last test builds were tracking: the
  certificate check now talks to Android the same safe way the rest of the
  patch does, so it can reach the system's trusted authorities without
  upsetting the game. Still measuring only — no connection is refused and
  nothing you see changes — pending confirmation on a phone.

## v4.340 (test)

- Continues bringing back the server-certificate check: a test build that
  records more detail about the check on the phone to pin down a start-up
  problem. Still measuring only — no connection is refused and nothing you
  see changes.

## v4.339 (test)

- The server-certificate check now actually runs on the phone (v4.338 could
  not reach the system trust store early in start-up and did nothing). It
  still only measures the check against the device's trusted authorities and
  logs the result, refusing no connection, so nothing you see changes. The
  enforcing version follows once the measurement confirms the real servers
  pass on a phone.

## v4.338 (test)

- Prepares the return of the server-certificate check, this time built the
  way the rest of the patch talks to Android. For now it only measures the
  check against the device's trusted authorities and logs the result; it
  does not yet refuse any connection, so nothing you see changes. The
  enforcing version follows once the measurement confirms the real servers
  pass on a phone.

## v4.337

- Reverts the test-only v4.336, which could stop the game connecting to
  the server. That patch added a check of the server's security
  certificate, but the check could not run on this player and refused
  every connection. It is pulled while it is reworked, and will return.
  If the game could not reach the server, it works again now.

## v4.335

- Fixes a freeze in French: in a match with the card Call Dragon (*Allié
  draconique*) the game stopped and closed. The game's own French text of
  this card has an empty condition, and the text parser went round in it
  without end. The patch now skips such a condition; the card shows the
  right text. No other card in any language has this mistake.

## v4.334

- The first read of the game's type list at start sometimes failed on some
  phones (it ran while the game was still starting) and was read again by
  the next step. It is now retried for up to half a second, so the start
  log no longer shows a failed step. Nothing else changes.

## v4.333

- Removes the diagnostic of 331/332: it found why the game's libraries load
  twice on some Xiaomi phones (the system loads the game's main library a
  second time as a dependency of the Unity engine). The patch already handles
  that since 329/330, so nothing changes for players.

## v4.332

- Fixes 331: on Android 14 (the Xiaomi) the game closed right at start. The
  new diagnostic also looked up which libraries called the load, and that
  lookup crashed while a library was loading. It now only records the Java
  call stack of a second load of the game, which worked there.

## v4.331 — replaced by 332 (closed the game at start on Android 14)

- Diagnostics only. On the Xiaomi phone where the game loads its own
  libraries into memory twice, the patch now records in its diagnostic
  report what loads them the second time (the Java call stack of each
  load), so the cause can be found. Nothing else changes.

## v4.330

- On the Xiaomi phone where 329 still did not help, the game loads its own
  libraries into memory **twice**, and the patch never noticed the game
  starting: the game showed a connection error (FailedConfigFetch) and later
  deleted its language pack. The patch now looks for the game in memory
  itself and attaches to the copy that actually starts. Its diagnostic report
  says which copy that was.

## Builder, 15 December 2026

- **Builder:** in APKs it builds, *Play* on the setup screen (after
  installing a language pack, for example) checks for a patch update first,
  as the game icon does. Before, a phone whose patch failed to start, and
  whose game then deleted the language pack, started every time from the
  setup screen and never got the patch that fixes it. A game that is still
  running is resumed as before.
- **Builder:** remembers the original XAPK of the last build and fills it
  in next time, as long as the file is still there.

## v4.329

- On some phones (seen on a Xiaomi with Android 14) the patch could load into
  the game **twice**. The two copies got in each other's way, the patch never
  started, the game showed a connection error (FailedConfigFetch) and later
  deleted its **language pack**, so the launcher asked to download it again.
  A second copy now stops before doing anything and writes where it came from
  to the diagnostic report.
- **Builder**: APKs it builds now (optional *APK only*, the APK level stays 4)
  have the same check in their loader, so a second copy no longer counts as a
  failed start of a new patch. Their diagnostic reports also include the
  system loader's warnings.

## v4.328

- **Sign-in by device** works again. The game used to pose as the Windows
  client (platform PC_CLIENT, a random fingerprint), so the server never
  accepted its device login and every start signed in with the saved
  password. Sign-in requests now go out as the Android game sends them. The
  first start after this update signs in with the password once more.

## v4.327

- Collection search finds **Chinese, Japanese and Korean** words of one or
  two characters again (龙, 抽, 召唤, 道具): since v3.324 a plain search word
  needed at least 3 characters.
- Logs and reports hide device IDs and fingerprints as well.

## v4.326

- Sign-in no longer stops at **error 5008** (ClientHttpErrorUnknown, only
  Retry) on the second start: when the Reborn server fails the sign-in by
  device (an error answer or no answer), the game signs in with the saved
  password instead, once, without asking the server again. Seen on a Galaxy
  S24+.

## v4.325 — new APK

- **New APK:** the game accepts only patches signed by the project, and
  looks for them only at the project's address. Someone on the same network,
  or another app on the phone, can no longer slip in a fake patch.
- **New APK:** the Stable channel moves to the project's new address as well.
- Fixes from a review of the whole project: a patch that hangs the game
  before its first picture is now taken back after three starts; a failed
  test patch no longer blocks all later updates; passwords and account
  names are hidden more thoroughly in logs and problem reports; picking a
  channel and switching automatic updates no longer undo each other.
- **Builder:** it no longer starts building while it is updating itself.
- Includes v3.322 and v3.324 (Reborn 1.4.0-beta, collection search).

## v3.324

- **Collection search from Reborn 1.4.0.** Each word must match: a card's
  name, text, types, keywords or colour; `#guard` (or `k:`) a keyword,
  `@wolf` (`t:`) a type, `!summon` (`m:`) a mechanic, `$hlaalu` or
  `c:battlemage` a class or house, `/gw` (`a:`) the first letters of the
  name; `-` before a word leaves those cards out (`#guard -#prophecy`).
  The first search after opening the collection takes about two seconds
  while the cards are read.
- The login screen gets Reborn's button row and a **Forgot password?**
  button that opens the Reborn site (not yet checked on a phone).

## v3.322

- Up to date with the PC release **Reborn 1.4.0-beta**: the game now tells
  the server it runs Reborn 1.4.0-beta (it said 1.3.1-beta). That release's
  fixes are on the server and apply on Android too: ranked matchmaking
  that widens the search the longer you wait, quest progress (Last Gasp,
  play/summon quests), about fifteen card fixes, the store's special offers,
  and fewer match freezes during the mulligan on a poor connection.
- Still to come from 1.4.0: the new collection search (`$hlaalu`,
  `c:battlemage`, `#guard`, `-` to exclude) and the new login buttons.

## v3.321

- Another try at the "Legends" screen hang on the Samsung Galaxy A25: the
  game's memory fix (the one from v2.315) is now put in place the moment
  the game's engine loads, before the engine first uses it, instead of a
  moment later.
- If the game still stops while starting, its log now records where each
  of the game's threads is waiting, so the cause can be found.
- The project now lives at
  [Solomag/tesl-reborn-android](https://github.com/Solomag/tesl-reborn-android)
  (ssorgatem, who started it, handed it over). Updates keep coming as
  before; the Test channel switches to the new address by itself.
- **Builder:** a Builder from before the move cannot update itself any
  more: download it once more from the
  [releases](https://github.com/Solomag/tesl-reborn-android/releases).

## v3.320

- The game no longer hangs on the "Legends" screen on every start after
  the first (seen on a Samsung Galaxy A25 with Android 16): the patch asks
  Unity for the game's folder once instead of again while Unity loads.

## v3.319 — new APK

- **New APK:** the frozen-picture fix of v2.318 now also works from the
  game's own Java code, so the picture comes back within about two
  seconds. The game asks to build *APK only* in the Builder and install it
  over the old one (your game data stays).
- With the new APK, updates from the launcher also fall back to the
  jsDelivr mirror when GitHub can't be reached (see v2.316).

## v2.318

- The picture no longer stays frozen while the music plays on (seen on a
  Xiaomi with Android 14, after minimizing the game and once without it):
  when no frame comes for a few seconds with the game on screen, the game
  gives Unity back the screen surface or the go-ahead it missed and goes
  on drawing, instead of waiting for a restart.

## v2.317

- Deck win/loss labels no longer fill the log with errors after the deck
  list is closed (the labels themselves looked fine).

## v2.316

- Updates where GitHub is blocked (mainland China): when a patch or the
  deck tracker can't be fetched from GitHub, the game fetches the same
  files from the jsDelivr mirror; they are checked as before. If the
  launcher's own update check fails, the game now checks again itself.
- The next **new APK** will use the mirror in the launcher's check too.

## v2.315

- Fixed a crash while the lobby loads on some newer phones (seen on a
  MEIZU 21 with Android 16; Unity logged "Using memoryadresses from more
  that 16GB of memory"). Unity's memory bookkeeping only had room for five
  4 GB address ranges; the patch keeps any further ranges in its own table.

## v2.304

- Settings → Preferences: a second deck tracker switch, **Deck tracker:
  count left only** (RDT shows "2" instead of "2/3"). It is saved in
  rdt/settings.json and takes effect without a restart. The two section
  headers are slightly shorter so both tracker rows fit.

## v2.301

- Settings → Preferences has a **Deck tracker (RDT)** switch under Game
  settings, styled like the game's own switches. It asks for a restart while
  the choice differs from what is running. It still uses
  `tesl-reborn-rdt.json`.
- File downloads accept a 304 answered from the game's HTTP cache. Before
  this, the RDT module was not fetched again after its local copy was
  removed.

## v2.297

- RDT: the module's own hooks are reported under "rdt module" in the hook
  cost log. Checked on a phone with the first published RDT release: it is
  downloaded, verified and cached, and runs from the cache on the next start.

## v2.296

- Loader for the optional Reborn Deck Tracker module (RDT, released from
  Solomag/RDT-Android). Off by default: only
  `tesl-reborn-rdt.json` with `{"enabled": true}` turns it on. The module is
  checked with an ed25519 signature, its revision, size and SHA-256 before it
  runs, and a broken module cannot stop the game.
- docs/rdt-m0-methods.md: the game methods and fields the tracker needs.

## v2.295

- Chat: the smiley swaps the keyboard for an emoji panel, like in
  messengers: all Reborn emojis by group, **SEND**, **DEL** (removes a whole
  emoji) and **ABC** to bring the keyboard back. The chat window moves up
  while the panel is open.
- Emojis typed on the phone keyboard become Reborn emojis (🙂 is sent as
  `:slight_smile:`), so PC players see the picture instead of an empty
  square; skin tones and coloured hearts use the nearest Reborn emoji.
  Received keyboard emojis are drawn the same way.

## v2.290

- Chat emojis no longer depend on the APK: a phone whose APK lacks them, or
  has those of an older Reborn plugin, takes them from the official plugin
  archive once (2 MB, every file checked). A Reborn plugin update with new
  emojis then needs only a patch.

## Builder, 12 November 2026 (evening)

- **Builder:** builds without its window with `--build` (the options of
  `builder.cli`, output to `--log`); `tools/fresh-apk.ps1` fetches the
  current Builders and builds a fresh APK with each.

## v2.288

- Versions read as **v2.288** (APK level, patch) in the game, the update
  notice and the setup screens *(setup screens: new APK)*, and Builders
  as **Builder 2.230**; built APKs are named so too.

## Builder, 12 November 2026

- The window closes again (the close button did nothing unless an update
  had been offered).
- The transfer over HTTPS no longer writes an error to the log when a
  phone or browser leaves during the secure connection setup.
- *APK only* and *Data ZIP only* are always shown, with a line on what each
  is for. Expert mode is gone: *Advanced connection* is a button in the
  transfer box.
- The Builder has its own icon (a gold arrow on dark stone), and on Windows
  10/11 a dark title bar on its window and dialogs.
- With two Builder windows open, the second one to update restarts from the
  build the first installed instead of downloading and swapping it again.

## v2.287

- A game that freezes after coming back is recognised after 12 s instead
  of 20; leaving it and opening it again restarts it.
- Back after a while, the game is restarted by itself when it froze after
  drawing a single frame (before, one frame counted as running). *(new APK)*

## v2.286

- Performance hints cover only the threads that run the game (9 instead
  of 18 on a Pixel 6 Pro).
- The account name is no longer written to the phone's system log.

## v2.285

- Phones that raise clocks for games (Pixels): the game's job workers,
  created after the start, now get the performance hints too, and on a
  phone with one fastest core they leave it to the main thread.

## v2.284

- Frame pacing no longer jumps when the phone's clock is changed.
- A downloaded patch that could not be read once (storage busy) is tried
  again instead of being refused for good. *(new APK)*
- **Builder:** an APK with any file name can be sent to the phone; a wrong
  XAPK gets a clear message.

## v2.283

- Starting the game from its icon no longer opens the multi-gigabyte game
  data each time (a shorter pause). *(new APK)*
- Test channel: the CPU and temperature report no longer runs on the
  game's main thread.
- **Builder:** Cancel stops at once also while copying, checking or
  packing the game data.

## v2.282

- Files the game shares with the setup screens are never read half-written
  (could switch off the restart after leaving the game while loading).
- After installing a new APK, the "new APK needed" notice goes away even
  when the game is opened from recent apps. *(new APK)*
- The update check is no longer postponed by tapping the icon often. *(new APK)*
- A text box used for the password no longer shows dots in the chat
  afterwards. *(new APK)*
- **Builder:** finds games installed with the Bethesda.net launcher; the
  transfer listens only on the chosen address.

## v2.281

- The **saved login** moved from the shared game folder to the game's
  private storage, which other apps and USB cannot read. Moved by itself.
- A new patch is kept only after the game has run for 15 seconds; one that
  breaks the start goes back to the previous patch by itself.
- Password managers: what they fill is handed over through private storage
  too. *(new APK)*

## v2.279

- The freeze watch no longer risks a long stall of its own after returning
  to the game (the same thread query that froze a Samsung for minutes).

## v2.278

- After **Log Out**, the username is filled in again even when the login form
  appears late.

## v2.277

- **Password managers** fill the login form: username and password together,
  from the suggestions in the keyboard. *(new APK)*
- **Restart in one tap:** when an update is downloaded during play, the game
  asks *Restart / Later* instead of waiting for you to restart it. Not shown
  in a battle. *(new APK; older APKs keep the notice)*
- **New APK notice:** when a patch needs a newer APK, the loading screen says
  so.
- The **text box** above the keyboard (chat, deck search, login) has the
  game's dark look. *(new APK)*
- **Sound settings** (Mute Music, volumes) are kept after a restart.
- **Log Out** stays logged out instead of signing straight back in; the
  username is kept for the form.
- Popups are checked once instead of three times at a battle start
  (shorter hitch).
- After an update the game says in one line what is new; this list is
  [CHANGELOG.md](CHANGELOG.md).

## v1.266

- **Popups fit the screen:** a popup taller than the screen (the arena rules
  before a match in Russian, on 20:9 phones) is scaled down so its buttons
  stay visible.
- **Frame rate after the background:** coming back to the game no longer
  drops a battle to 30 FPS.

## v1.262

- **Simplified Chinese** as a full game language: menus, cards, store and
  server texts, its own entry in the language list.
- Chinese battles no longer freeze after the mulligan.
- Player names are no longer translated.
- The frame-rate limit holds on phones that tried to raise it themselves.
