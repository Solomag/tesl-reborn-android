// Finding libil2cpp without relying on Frida's module observer (report 152).
// On a Xiaomi (HyperOS) the game's libraries, with the gadget, load into the
// process twice. With the second core stopped by the process guard, the first
// still never saw il2cpp start: frida-il2cpp-bridge waits for libil2cpp.so
// through Process.attachModuleObserver and hooks il2cpp_init of the first one
// it is told about. Either the observer stays silent there, or libil2cpp is
// loaded twice and the game runs on the other copy. This replaces the bridge's
// initialize: the observer still answers first where it works; besides it,
// /proc/self/maps is read every 100 ms for every libil2cpp.so load. Each one
// gets its il2cpp_init hooked, and il2cpp_get_corlib is polled on each in case
// init ran before the hook. The copy that starts becomes Il2Cpp.module.
(function () {
  const bridge = globalThis.Il2Cpp;
  if (!bridge || typeof bridge.initialize !== 'function') return;
  const NAME = 'libil2cpp.so';
  const POLL_MS = 100;
  let chosen = null;

  const describeLoads = () => {
    try {
      const loads = teslRebornLoads(/\/(libil2cpp|libunity|libmain)\.so$/);
      return loads.map(load => `${load.name}@${load.base}`).join(' ') || 'none in maps';
    } catch (error) { return `maps unavailable: ${error}`; }
  };

  const moduleAt = base => {
    try {
      const found = Process.findModuleByAddress(base);
      if (found && found.base.equals(base)) return found;
    } catch (_) {}
    try {
      for (const found of Process.enumerateModules()) if (found.base.equals(base)) return found;
    } catch (_) {}
    return null;
  };

  bridge.initialize = function (blocking = false) {
    if (chosen && !chosen.corlib().isNull()) return Promise.resolve(false);
    return new Promise(resolve => {
      const started = Date.now();
      const candidates = new Map();
      let settled = false, observer = null, timer = null, warned = false, scans = 0, failures = 0;

      const finish = (candidate, how, value) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        try { if (observer) observer.detach(); } catch (_) {}
        for (const other of candidates.values()) try { if (other.hook) other.hook.detach(); } catch (_) {}
        chosen = candidate;
        Reflect.defineProperty(bridge, 'module', { value: candidate.module });
        // Earliest safe point for a hook to install: il2cpp is up and this is the
        // copy that started, but the bridge has not built its metadata yet -- that
        // runs when the initialize() promise resolves below and blocks the thread
        // for ~2 s. A setInterval cannot preempt that block; this synchronous call
        // can, so a hook that must be in place before the first connection (the TLS
        // verifier, hook/09) registers teslRebornOnIl2cppReady and installs here.
        try { if (typeof globalThis.teslRebornOnIl2cppReady === 'function') globalThis.teslRebornOnIl2cppReady(candidate.module); } catch (_) {}
        const extra = candidates.size > 1 || how !== 'il2cpp_init' ? 4 : 3;
        teslRebornLog(extra, `il2cpp: ${how} in ${candidate.module.path} at ${candidate.base} after ${Date.now() - started} ms; ` +
          `candidates: ${[...candidates.values()].map(c => `${c.base} (${c.sources.join('+')}${c.hook ? ', init hooked' : ''})`).join(', ')}; loads: ${describeLoads()}`);
        resolve(value);
      };

      const prepare = candidate => {
        if (candidate.module || settled) return;
        candidate.module = candidate.given || moduleAt(candidate.base);
        if (!candidate.module) return; // Frida does not know it yet: retried on the next scan.
        try {
          const corlib = new NativeFunction(candidate.module.getExportByName('il2cpp_get_corlib'), 'pointer', []);
          candidate.corlib = corlib;
          if (!corlib().isNull()) { finish(candidate, 'already started', false); return; }
          candidate.hook = Interceptor.attach(candidate.module.getExportByName('il2cpp_init'), {
            onEnter() { candidate.entered = true; },
            onLeave() {
              if (blocking) finish(candidate, 'il2cpp_init', true);
              else setImmediate(() => finish(candidate, 'il2cpp_init', false));
            }
          });
        } catch (error) {
          if (failures++ < 3) teslRebornLog(5, `il2cpp: cannot watch ${candidate.base}: ${error}`);
        }
      };

      const add = (base, given, source) => {
        if (settled) return;
        const key = base.toString();
        let candidate = candidates.get(key);
        if (!candidate) candidates.set(key, candidate = { base, given, module: null, corlib: null, hook: null, sources: [], entered: false, setSince: 0 });
        if (!candidate.sources.includes(source)) candidate.sources.push(source);
        if (given && !candidate.given) candidate.given = given;
        prepare(candidate);
      };

      const scan = () => {
        if (settled) return;
        scans++;
        // Maps every tick for the first 10 s, then every second.
        if (scans <= 100 || scans % 10 === 0) {
          try { for (const load of teslRebornLoads(/\/libil2cpp\.so$/)) add(ptr(load.base), null, 'maps'); } catch (_) {}
        }
        for (const candidate of candidates.values()) {
          if (settled) return;
          if (!candidate.module) prepare(candidate);
          // il2cpp_get_corlib turns non-NULL part way through il2cpp_init:
          // an init the hook saw start is waited for to return. One no hook
          // saw (it began before the hook) counts once corlib has stayed
          // set for a second, like the bridge's own fallback.
          else if (candidate.corlib && !candidate.entered) {
            if (candidate.corlib().isNull()) candidate.setSince = 0;
            else if (!candidate.setSince) candidate.setSince = Date.now();
            else if (Date.now() - candidate.setSince >= 1000) finish(candidate, 'found started by polling', false);
          }
        }
        if (!warned && Date.now() - started > 10000) {
          warned = true;
          teslRebornLog(5, `il2cpp: not started after 10 s; ${candidates.size} libil2cpp found ` +
            `(${[...candidates.values()].map(c => `${c.base}${c.module ? '' : ' unknown to Frida'}`).join(', ') || 'none'}); loads: ${describeLoads()}`);
        }
      };

      try {
        observer = Process.attachModuleObserver({
          onAdded(module) { if (module.name === NAME) setImmediate(() => add(module.base, module, 'observer')); }
        });
      } catch (_) {}
      const already = Process.findModuleByName(NAME);
      if (already) add(already.base, already, 'loaded');
      if (!settled) timer = setInterval(scan, POLL_MS);
    });
  };
})();
