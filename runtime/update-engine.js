// TESL Reborn Android loader API 1. No game credentials are used here.
function createRebornUpdater(io, embedded) {
  const LIMIT = 4 * 1024 * 1024;
  const TRIALS = 3;
  const defaults = { enabled: true, feedUrl: embedded.feedUrl || "", allowLocalUpdates: false, safeMode: false };
  const config = Object.assign({}, defaults, io.readJSON("config", 8192) || {});
  let state = io.readJSON("state", 32768);
  if (!state || state.schema !== 1 || !Array.isArray(state.rejected))
    state = { schema: 1, active: null, previous: null, pending: null, booting: null, rejected: [] };
  let selected = embedded.meta;
  let trial = false;
  let busy = false;
  let checked = false;
  let lastStatus = "starting";

  function report(status, detail) {
    lastStatus = status;
    io.log(`updater: ${status}${detail ? " — " + detail : ""}`);
    try {
      io.writeJSON("status", { loaderApi: 1, status, detail: detail || "", current: selected,
        pending: state.pending, previous: state.previous, at: new Date().toISOString() });
    } catch (_) {}
  }
  function save() { io.writeJSON("state", state); }
  function httpsOrigin(url) {
    if (typeof url !== "string" || url.length > 2048) throw Error("Invalid update URL");
    // Deliberately excludes credentials, query strings, fragments and HTTP.
    const match = /^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(\/[^\s?#\\]*)?$/i.exec(url);
    if (!match) throw Error("Updates require a public HTTPS URL without credentials/query/fragment");
    return `https://${match[1].toLowerCase()}:${Number(match[2] || 443)}`;
  }
  // Only what proves the file or manifest wrong rejects a hash for good; a
  // read that failed (storage busy, removed) does not.
  function integrityError(message) { const error = Error(message); error.integrity = true; return error; }
  // Only feeds of this project: a feed URL in the shared external storage
  // can be rewritten by other apps on Android 8-10.
  function allowedUrl(url) {
    const prefixes = Array.isArray(embedded.allowedFeeds) ? embedded.allowedFeeds : [];
    return typeof url === "string" && !/\/\.{1,2}(?:\/|$)|%/.test(url) &&
      prefixes.some(prefix => typeof prefix === "string" && prefix.endsWith("/") && url.startsWith(prefix));
  }
  // What the release key signs (tools/core_signing.py builds the same text).
  // A local inbox test is signed as such and is never a release: a leaked
  // test manifest cannot reach phones through a feed.
  function signedText(meta) {
    return [meta.signedFor === "inbox" ? "tesl-reborn-core-inbox-v1" : "tesl-reborn-core-v1", meta.format, meta.loaderApi, meta.gameVersionCode, meta.abi,
      meta.revision, meta.version, meta.bytes, meta.sha256].join("\n");
  }
  function bytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  // A manifest without a signature (one an older loader saved) or with a
  // wrong one proves nothing about its file: the content hash is not
  // rejected, so the signed release of the same file can come again.
  function checkSignature(clean) {
    if (typeof embedded.publicKey !== "string" || !/^[a-f0-9]{64}$/.test(embedded.publicKey))
      throw Error("No release key in this APK");
    if (!clean.signature) throw Error("Unsigned release manifest");
    const text = signedText(clean), message = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) message[i] = text.charCodeAt(i) & 0xff;
    if (!io.verifySignature(message, bytes(clean.signature), bytes(embedded.publicKey))) {
      const error = Error("Release manifest signature does not match");
      error.badSignature = `${clean.sha256}:${clean.signature}`;
      throw error;
    }
  }
  // The launcher cannot check signatures: it skips a manifest whose exact
  // signature failed here (only that copy, so the real release still comes).
  // That entry (file and revision) is not taken again; the file stays usable.
  function failed(meta) {
    if (!meta || typeof meta.sha256 !== "string") return;
    const key = `${meta.sha256}:${meta.revision}`, list = Array.isArray(state.failedReleases) ? state.failedReleases : [];
    if (!list.includes(key)) state.failedReleases = list.concat(key).slice(-16);
  }
  // The running file: a trial of the same bytes (a test of the release's
  // file, the release of a tested build) failing does not make it bad.
  function proven(hash) {
    return !!state.active && state.active.sha256 === hash;
  }
  function failedBefore(meta) {
    return Array.isArray(state.failedReleases) && state.failedReleases.includes(`${meta.sha256}:${meta.revision}`);
  }
  function inboxStaged() {
    return Array.isArray(state.inboxStaged) ? state.inboxStaged : [];
  }
  function badSignature(key) {
    const list = Array.isArray(state.badSignatures) ? state.badSignatures : [];
    if (!list.includes(key)) state.badSignatures = list.concat(key).slice(-16);
  }
  function validate(meta) {
    if (!meta || meta.schema !== 1 || meta.format !== "tesl-reborn-hook-v1" ||
        meta.loaderApi !== 1 || meta.gameVersionCode !== 11009 || meta.abi !== "arm64-v8a" ||
        !Number.isSafeInteger(meta.revision) || meta.revision < 1 ||
        typeof meta.version !== "string" || !/^[a-z0-9._+-]{1,80}$/i.test(meta.version) ||
        !Number.isSafeInteger(meta.bytes) || meta.bytes < 1 || meta.bytes > LIMIT ||
        typeof meta.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(meta.sha256) ||
        meta.signature !== undefined && meta.signature !== null &&
          (typeof meta.signature !== "string" || !/^[a-f0-9]{128}$/.test(meta.signature)))
      throw integrityError("Incompatible or invalid Android release manifest");
    const clean = { schema: 1, format: meta.format, loaderApi: 1, gameVersionCode: 11009,
      abi: "arm64-v8a", revision: meta.revision, version: meta.version,
      bytes: meta.bytes, sha256: meta.sha256 };
    if (meta.signature) clean.signature = meta.signature;
    if (meta.signedFor === "inbox") clean.signedFor = "inbox";
    return clean;
  }
  function verify(meta, code) {
    validate(meta);
    if (typeof code !== "string" || io.byteLength(code) !== meta.bytes ||
        io.sha256(code) !== meta.sha256 || !code.startsWith("// TESL-REBORN-ANDROID-CORE v1\n"))
      throw integrityError("Hook size, SHA-256 or Android format mismatch");
    return code;
  }
  function readCore(meta) {
    const clean = validate(meta);
    if (clean.sha256 === embedded.meta.sha256) return verify(clean, embedded.code);
    return verify(clean, io.readCore(clean.sha256, LIMIT));
  }
  function reject(hash) {
    if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash) && !state.rejected.includes(hash))
      state.rejected = state.rejected.concat(hash).slice(-16);
  }
  // A local inbox test does not raise the floor for releases: an old test
  // with a high revision (the inbox sits in shared storage on Android 8-10)
  // must not hold back every feed release below it. While a test runs, the
  // release it replaced (previous) still counts, so it is not fetched again.
  function floor(inbox) {
    const saved = [state.active, state.pending];
    if (!inbox && state.active && state.active.signedFor === "inbox") saved.push(state.previous);
    return Math.max(embedded.meta.revision, ...saved.map(m => {
      try { return !inbox && m.signedFor === "inbox" ? 0 : validate(m).revision; } catch (_) { return 0; }
    }));
  }
  function wanted(meta) {
    const clean = validate(meta);
    return clean.revision > floor(clean.signedFor === "inbox") && !state.rejected.includes(clean.sha256) && !failedBefore(clean);
  }
  function stage(meta, code, inbox) {
    const clean = validate(meta);
    if (!inbox) delete clean.signedFor;
    if (!wanted(clean)) return false;
    checkSignature(clean);
    verify(clean, code);
    // Store immutable content first, then atomically publish the state pointer.
    io.writeCore(clean.sha256, code);
    verify(clean, io.readCore(clean.sha256, LIMIT));
    state.pending = clean;
    // Each inbox file is staged once: one left in place does not come back
    // over every later release.
    if (inbox) state.inboxStaged = inboxStaged().concat(`${clean.sha256}:${clean.revision}`).slice(-16);
    save();
    report("restart-required", clean.version);
    return true;
  }
  function boot() {
    verify(embedded.meta, embedded.code);
    // A trial that never reached ready() may have been killed from outside
    // (a forced stop, Android under the lock screen) rather than broken: it
    // is rejected only after TRIALS starts in a row without ready().
    if (state.booting && (state.bootTries || 1) >= TRIALS) {
      // A file that already reached ready() (the same bytes as a test or a
      // release of the tested build) is not proven bad by a killed trial.
      if (!proven(state.booting)) reject(state.booting);
      else failed([state.pending, state.previous].find(m => m && m.sha256 === state.booting));
      state.pending = null;
      state.booting = null;
      state.bootTries = 0;
      save();
      report("rolled-back", `The trial hook did not finish initialization ${TRIALS} times`);
    }
    // Local updates turned off under a running test: the release it replaced
    // (previous, which reached ready() as active) is the active file again,
    // not a trial that killed starts could reject. A pending release of the
    // test's file runs first: while the test is active, its failure only marks
    // that entry (proven), and the next start promotes.
    if (!config.safeMode && !config.allowLocalUpdates && state.active && state.active.signedFor === "inbox" &&
        !(state.pending && state.pending.signedFor !== "inbox" && state.pending.sha256 === state.active.sha256) &&
        state.previous && state.previous.signedFor !== "inbox" &&
        !state.rejected.includes(state.previous.sha256) && !failedBefore(state.previous)) {
      state.active = state.previous;
      state.previous = null;
      save();
    }
    if (!config.safeMode && config.allowLocalUpdates) {
      try {
        const local = io.readJSON("inboxManifest", 32768);
        if (local && wanted(local)) {
          if (inboxStaged().includes(`${local.sha256}:${local.revision}`))
            report("local-update-already-staged", "Give the inbox test a new revision to run it again");
          else stage(local, io.readInbox(LIMIT), true);
        }
      } catch (error) { report("local-update-rejected", String(error)); }
    }
    if (config.safeMode) {
      report("safe-mode", "Using the hook embedded in the APK");
    } else {
      const candidates = [state.pending, state.active, state.previous].filter(Boolean);
      for (const candidate of candidates) {
        try {
          const clean = validate(candidate);
          if (clean.revision < embedded.meta.revision) continue;
          // Inbox tests run only while local updates are on.
          if (clean.signedFor === "inbox" && !config.allowLocalUpdates) continue;
          if (state.rejected.includes(clean.sha256)) continue;
          if (candidate !== state.active && failedBefore(clean)) continue;
          // The launcher (PrelaunchUpdater) stages without checking the
          // signature; active and previous were pending once and checked then.
          if (candidate === state.pending) checkSignature(clean);
          readCore(clean);
          selected = clean;
          // Any fallback to previous is also a trial, committed only by ready().
          // A release of the same file as the running test is a new entry too.
          trial = !state.active || selected.sha256 !== state.active.sha256 || selected.revision !== state.active.revision ||
            (selected.signedFor === "inbox") !== (state.active.signedFor === "inbox");
          break;
        } catch (error) {
          // A pending patch that cannot be read is dropped either way, so the
          // same revision can be downloaded again unless it was proven bad.
          if (error && error.integrity) reject(candidate && candidate.sha256);
          if (error && error.badSignature) badSignature(error.badSignature);
          if (candidate === state.pending) state.pending = null;
          save();
          report(error && error.integrity ? "cached-update-rejected" : "cached-update-unreadable", String(error));
        }
      }
    }
    if (trial) {
      state.bootTries = state.booting === selected.sha256 ? (state.bootTries || 1) + 1 : 1;
      state.booting = selected.sha256;
      save();
    } else if (state.booting && !config.safeMode) {
      // The unfinished trial is no longer a candidate (a newer APK embeds it,
      // or its file was dropped): a leftover mark would hold every later
      // update back, since the launcher waits for it to be resolved first.
      state.booting = null;
      state.bootTries = 0;
      save();
    }
    report("loading", `${selected.version} (${trial ? "trial" : "current"})`);
    try {
      io.evaluate(readCore(selected));
    } catch (error) {
      // An exception may follow partial hook installation: never install a
      // second hook in the same process. Recovery occurs on the next launch.
      // A hook that throws is broken, not interrupted: no further tries.
      if (trial) {
        if (!proven(selected.sha256)) reject(selected.sha256);
        else failed(selected);
        if (state.pending && state.pending.sha256 === selected.sha256) state.pending = null;
        state.booting = null;
        state.bootTries = 0;
        save();
      }
      report("load-failed-restart", String(error));
    }
  }
  function ready() {
    if (trial) {
      const old = state.active || embedded.meta;
      // Previous is always a release: the fallback, and the release floor
      // while a test runs (also a test of the same file). A test it replaces
      // is not kept.
      if (old.signedFor !== "inbox" && (old.sha256 !== selected.sha256 || selected.signedFor === "inbox"))
        state.previous = old;
      state.active = selected;
      if (state.pending && state.pending.sha256 === selected.sha256) state.pending = null;
      state.booting = null;
      state.bootTries = 0;
      save();
      trial = false;
    }
    report("ready", selected.version);
  }
  function check(get) {
    if (checked || busy || config.safeMode || !config.enabled) return;
    checked = true;
    if (!config.feedUrl) { report("no-feed", "HTTPS update channel has not been configured"); return; }
    // The repository's old owner address (a game started from recents skips
    // the launcher, which moves it in the file).
    const feed = String(config.feedUrl).replace(/^https:\/\/raw\.githubusercontent\.com\/ssorgatem\/tesl-reborn-android\//,
      "https://raw.githubusercontent.com/Solomag/tesl-reborn-android/");
    let origin;
    try {
      origin = httpsOrigin(feed);
      if (!allowedUrl(feed)) throw Error("Update feed is not one of this project's channels");
    }
    catch (error) { report("update-error", String(error)); return; }
    busy = true;
    report("checking");
    try {
      get(feed, (status, text) => {
        try {
          if (status !== 200 || io.byteLength(text) > 32768) throw Error(`Manifest HTTP ${status} or oversized response`);
          const manifest = JSON.parse(text);
          validate(manifest);
          if (!wanted(manifest)) { busy = false; report("up-to-date"); return; }
          // Before the payload: a manifest that is not ours costs no download.
          const signed = validate(manifest); delete signed.signedFor; checkSignature(signed);
          if (httpsOrigin(manifest.url) !== origin || !allowedUrl(manifest.url))
            throw Error("Hook and manifest must come from the same project channel");
          get(manifest.url, (codeStatus, code) => {
            try {
              if (codeStatus !== 200) throw Error(`Hook HTTP ${codeStatus}`);
              stage(manifest, code);
            } catch (error) { report("update-error", String(error)); }
            finally { busy = false; }
          });
        } catch (error) {
          busy = false;
          // The launcher cannot check signatures: tell it to skip this copy.
          if (error && error.badSignature) { badSignature(error.badSignature); save(); }
          report("update-error", String(error));
        }
      });
    } catch (error) { busy = false; report("update-error", String(error)); }
  }
  return { boot, ready, check, stage, validate, verify, httpsOrigin,
    current: () => selected, status: () => lastStatus };
}
