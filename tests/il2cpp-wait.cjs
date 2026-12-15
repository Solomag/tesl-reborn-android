// Finding libil2cpp without Frida's module observer (report 152: the game's
// libraries load twice, the bridge's wait for il2cpp never ended).
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const guard = fs.readFileSync('runtime/process-guard.js', 'utf8');
const wait = fs.readFileSync('runtime/il2cpp-wait.js', 'utf8');

const P = value => ({ value: BigInt(value), equals(other) { return other && this.value === other.value; },
  toString() { return `0x${this.value.toString(16)}`; } });
const NULL = { isNull: () => true }, SET = { isNull: () => false };

function world({ maps = [], known = {}, observer = true } = {}) {
  const w = { maps, hooks: [], started: new Set(), logs: [], observers: [], known };
  w.module = (base, path) => ({ name: 'libil2cpp.so', base: P(base), path,
    getExportByName: name => ({ fn: name, base }) });
  const mapsText = () => w.maps.map(([base, path]) => `${base.slice(2)}-ffff r--p 00000000 fd:01 1 ${path}`).join('\n') + '\n';
  const natives = {
    __android_log_write: (priority, tag, text) => { w.logs.push([priority, text]); return 0; },
    open: () => 3, close: () => 0,
    read: (fd, buffer) => { const all = mapsText(); const chunk = all.slice(buffer.at, buffer.at + 70); buffer.at += chunk.length; buffer.text = chunk; return chunk.length; },
  };
  const c = { console: { log() {} }, setInterval, clearInterval, setImmediate, ptr: P,
    Il2Cpp: { initialize: () => { throw Error('the bridge wait must not be used'); } },
    Memory: { allocUtf8String: x => x, alloc: () => ({ at: 0, text: '', readByteArray() { return Uint8Array.from(Buffer.from(this.text, 'latin1')).buffer; } }) },
    NativeFunction: function (address) {
      if (typeof address === 'string') return natives[address];
      if (address.fn === 'il2cpp_get_corlib') return () => (w.started.has(address.base) ? SET : NULL);
      throw Error(`unexpected ${address.fn}`);
    },
    Interceptor: { attach(address, callbacks) { const hook = { address, callbacks, detached: false, detach() { this.detached = true; } }; w.hooks.push(hook); return hook; } },
    Process: {
      getModuleByName: () => ({ getExportByName: name => name }),
      findModuleByName: name => (w.loadedFirst && name === 'libil2cpp.so' ? w.loadedFirst : null),
      findModuleByAddress: address => w.known[address.toString()] || null,
      enumerateModules: () => Object.values(w.known),
      attachModuleObserver(callbacks) { if (!observer) throw Error('no observer'); w.observers.push(callbacks); return { detach() {} }; },
    } };
  vm.createContext(c);
  vm.runInContext(guard + '\n' + wait, c);
  w.c = c;
  // il2cpp_init of one copy runs: its hook's onLeave, as on the game thread.
  // enter: il2cpp_init begins (corlib is set part way through); leave: it returns.
  w.enter = base => { for (const h of w.hooks) if (h.address.base === base && !h.detached) h.callbacks.onEnter(); w.started.add(base); };
  w.leave = base => { for (const h of w.hooks) if (h.address.base === base && !h.detached) h.callbacks.onLeave(); };
  w.init = base => { w.enter(base); w.leave(base); };
  return w;
}
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  // Normal phone: the observer reports libil2cpp, il2cpp_init is hooked and picks it.
  {
    const w = world();
    const m = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so');
    const result = w.c.Il2Cpp.initialize();
    w.observers[0].onAdded({ name: 'libunity.so', base: P('0x4000') });
    w.observers[0].onAdded(m);
    await tick(5);
    assert.equal(w.hooks.length, 1);
    w.init('0x5000');
    assert.equal(await result, false);
    assert.equal(w.c.Il2Cpp.module, m);
    assert(w.logs.some(([p, t]) => p === 3 && /il2cpp: il2cpp_init in .*libil2cpp\.so at 0x5000/.test(t)));
    assert(w.hooks.every(h => h.detached));
    // perform calls initialize again: answered at once.
    assert.equal(await w.c.Il2Cpp.initialize(), false);
  }
  console.log('PASS: il2cpp wait — the observer path still works');

  // The observer is silent (report 152): libil2cpp is found in /proc/self/maps.
  {
    const w = world({ observer: false });
    const m = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so');
    const result = w.c.Il2Cpp.initialize();
    await tick(150);
    assert.equal(w.hooks.length, 0, 'nothing to hook before the library loads');
    w.maps.push(['0x5000', m.path]);
    await tick(150);
    assert.equal(w.hooks.length, 0, 'Frida does not know the module yet: it is retried');
    w.known['0x5000'] = m;
    await tick(150);
    assert.equal(w.hooks.length, 1);
    w.init('0x5000');
    assert.equal(await result, false);
    assert.equal(w.c.Il2Cpp.module, m);
  }
  console.log('PASS: il2cpp wait — a silent observer: found by reading maps');

  // libil2cpp loaded twice; the game starts the second copy.
  {
    const w = world();
    const a = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so'), b = w.module('0x9000', '/data/app/x/lib/arm64/libil2cpp.so');
    w.known['0x5000'] = a; w.known['0x9000'] = b;
    w.maps.push(['0x5000', a.path], ['0x9000', b.path], ['0x3000', '/data/app/x/lib/arm64/libunity.so']);
    const result = w.c.Il2Cpp.initialize();
    w.observers[0].onAdded(a);
    await tick(150);
    assert.equal(w.hooks.length, 2);
    w.init('0x9000');
    assert.equal(await result, false);
    assert.equal(w.c.Il2Cpp.module, b);
    const line = w.logs.find(([, t]) => /il2cpp: il2cpp_init/.test(t));
    assert.equal(line[0], 4, 'two copies: logged at info');
    assert(/0x5000 \(observer\+maps, init hooked\), 0x9000 \(maps, init hooked\)/.test(line[1]) && /libil2cpp\.so@0x5000 libil2cpp\.so@0x9000/.test(line[1]) && /libunity\.so@0x3000/.test(line[1]));
  }
  console.log('PASS: il2cpp wait — two copies: the one that starts is used');

  // init ran unseen (no hook could catch it): il2cpp_get_corlib polling finds it.
  {
    const w = world({ observer: false });
    const m = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so');
    w.known['0x5000'] = m; w.maps.push(['0x5000', m.path]);
    const result = w.c.Il2Cpp.initialize();
    await tick(150);
    w.started.add('0x5000');
    assert.equal(await result, false);
    assert.equal(w.c.Il2Cpp.module, m);
    assert(w.logs.some(([p, t]) => p === 4 && /found started by polling/.test(t)));
  }
  console.log('PASS: il2cpp wait — an init no hook saw is found by polling');

  // An init the hook saw start is waited for to return, though corlib is set before (Palace).
  {
    const w = world();
    const m = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so');
    let done = false;
    const result = w.c.Il2Cpp.initialize().then(v => { done = true; return v; });
    w.observers[0].onAdded(m);
    await tick(5);
    w.enter('0x5000');
    await tick(1300);
    assert.equal(done, false, 'resolved while il2cpp_init was still running');
    w.leave('0x5000');
    assert.equal(await result, false);
    assert(w.logs.some(([, t]) => /il2cpp: il2cpp_init in/.test(t)));
  }
  console.log('PASS: il2cpp wait — a running il2cpp_init is waited for to return');

  // Already started when the core runs (core updated in a running game).
  {
    const w = world();
    const m = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so');
    w.loadedFirst = m; w.started.add('0x5000');
    assert.equal(await w.c.Il2Cpp.initialize(), false);
    assert.equal(w.c.Il2Cpp.module, m);
    assert.equal(w.hooks.length, 0);
  }
  console.log('PASS: il2cpp wait — already started');

  // The main-thread flavour (blocking): resolves true from il2cpp_init itself.
  {
    const w = world();
    const m = w.module('0x5000', '/data/app/x/lib/arm64/libil2cpp.so');
    w.loadedFirst = m;
    const result = w.c.Il2Cpp.initialize(true);
    w.init('0x5000');
    assert.equal(await result, true);
  }
  console.log('PASS: il2cpp wait — blocking initialize resolves true on il2cpp_init');
})().catch(error => { console.error(error); process.exit(1); });
