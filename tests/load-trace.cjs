// Who loads the game's libraries (report 153): the Java stack of each load of
// libmain/libunity/libil2cpp goes to logcat, through JNI.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const guard = fs.readFileSync('runtime/process-guard.js', 'utf8');
const trace = fs.readFileSync('runtime/load-trace.js', 'utf8');

const STACK = 'java.lang.Throwable\n\tat java.lang.Runtime.nativeLoad(Native Method)\n\tat java.lang.System.loadLibrary(System.java:1)\n' +
  '\tat com.unity3d.player.UnityPlayer.loadLibraryStatic(Unknown Source:2)\n\tat com.unity3d.player.UnityPlayer.<clinit>(Unknown Source:13)\n';
const NULL = { isNull: () => true };
// A table of function pointers: table.add(i * 8).readPointer() names slot i.
const table = kind => ({ add: offset => ({ readPointer: () => ({ kind, slot: offset / 8 }) }) });
const object = name => ({ name, isNull: () => false });

function world({ attached = true, throwsAt = null, stack = STACK } = {}) {
  const w = { logs: [], hooks: [], frames: 0, timers: [] };
  const vmPointer = { readPointer: () => table('vm') };
  const envPointer = { readPointer: () => table('env') };
  const jni = {
    6: (env, name) => object(name), 17: () => { w.cleared = true; },
    19: () => { w.frames++; return 0; }, 20: () => { w.frames--; return NULL; },
    30: () => object('throwable'), 33: () => object('init'), 113: () => object('method'),
    116: (env, cls, method, args) => { assert.equal(args.value.name, 'throwable'); return object('stack'); },
    169: () => ({ isNull: () => false, readUtf8String: () => stack }), 170: () => { w.released = true; },
    228: () => (w.pending ? 1 : 0),
  };
  const natives = {
    __android_log_write: (priority, tag, text) => { w.logs.push([priority, text]); return 0; },
    JNI_GetCreatedJavaVMs: (out, size, count) => { out.value = vmPointer; count.value = 1; return 0; },
  };
  const c = { console: { log() {} }, NULL, Backtracer: { ACCURATE: 'accurate' },
    setTimeout: (fn, ms) => { w.timers.push([fn, ms]); },
    Thread: { backtrace: context => [{ sub: () => '0x10', toString: () => '0x7010' }] },
    Memory: { allocUtf8String: x => x, alloc: () => ({ value: null, readPointer() { return this.value; }, writePointer(v) { this.value = v; }, readS32() { return this.value; } }) },
    NativeFunction: function (address) {
      if (typeof address === 'string') return natives[address];
      if (address.kind === 'vm' && address.slot === 6)
        return (vmArg, out) => { if (!attached) return -2; out.value = envPointer; return 0; };
      if (address.kind === 'env') {
        const f = jni[address.slot];
        if (!f) throw Error(`unexpected JNI slot ${address.slot}`);
        return (...args) => { const result = f(...args); if (throwsAt === address.slot) w.pending = true; return result; };
      }
      throw Error('unexpected function');
    },
    Interceptor: { attach(address, callbacks) { const hook = { address, callbacks, detached: false, detach() { this.detached = true; } }; w.hooks.push(hook); return hook; } },
    Process: { id: 77, pointerSize: 8, getCurrentThreadId: () => 77,
      getModuleByName: () => ({ getExportByName: name => name }),
      findModuleByAddress: () => ({ name: 'libnativeloader.so', base: '0x7000' }) } };
  vm.createContext(c);
  vm.runInContext(guard + '\n' + trace, c);
  w.dlopen = (name, path) => {
    for (const h of w.hooks) if (h.address === name)
      h.callbacks.onEnter.call({ context: {} }, [path === null ? NULL : { isNull: () => false, readCString: () => path }]);
  };
  return w;
}
const texts = w => w.logs.map(([, t]) => t);

{
  const w = world();
  assert(w.logs.some(([p, t]) => p === 4 && /^load trace 1: core loaded in process 77; Java: \[1\/1\] .*UnityPlayer\.<clinit>/.test(t)));
  assert(texts(w).some(t => /^load trace 1: native: \[1\/1\] libnativeloader\.so@0x7000\+0x10/.test(t)));
  assert.equal(w.frames, 0, 'local frame popped');
  assert(w.released, 'UTF chars released');
  assert.deepEqual(w.hooks.map(h => h.address), ['android_dlopen_ext', 'dlopen']);
  assert.equal(w.timers[0][1], 60000);
  const before = w.logs.length;
  w.dlopen('android_dlopen_ext', '/data/app/x/lib/arm64/libfoo.so');
  w.dlopen('dlopen', null);
  assert.equal(w.logs.length, before, 'other libraries are not traced');
  w.dlopen('android_dlopen_ext', '/data/app/x/lib/arm64/libmain.so');
  assert(w.logs.some(([p, t]) => p === 5 && /^load trace 2: android_dlopen_ext\(\/data\/app\/x\/lib\/arm64\/libmain\.so\) on thread 77; Java: .*UnityPlayer/.test(t)));
  w.dlopen('dlopen', 'libil2cpp.so');
  assert(texts(w).some(t => /^load trace 3: dlopen\(libil2cpp\.so\)/.test(t)));
  for (let i = 0; i < 10; i++) w.dlopen('dlopen', 'libunity.so');
  const numbers = () => new Set(texts(w).map(t => /^load trace (\d+)/.exec(t)[1])).size;
  assert.equal(numbers(), 8, 'other libraries: at most 6 traces');
  // libmain keeps its own budget after the others used theirs.
  w.dlopen('android_dlopen_ext', '/data/app/y/lib/arm64/libmain.so');
  assert(texts(w).some(t => /^load trace 9: android_dlopen_ext\(\/data\/app\/y\/lib\/arm64\/libmain\.so\)/.test(t)));
  for (let i = 0; i < 5; i++) w.dlopen('android_dlopen_ext', '/data/app/y/lib/arm64/libmain.so');
  assert.equal(numbers(), 10, 'libmain: at most 4 traces');
  w.timers[0][0]();
  assert(w.hooks.every(h => h.detached), 'hooks removed after a minute');
}
console.log('PASS: load trace — Java stack of the first load and of later library loads');

{
  const w = world({ attached: false });
  assert(texts(w).some(t => /^load trace 1: core loaded .*Java: \[1\/1\] thread not attached to Java$/.test(t)));
}
console.log('PASS: load trace — a thread without Java is reported, not an error');

{
  const w = world({ throwsAt: 30 });
  assert(texts(w).some(t => /Java: \[1\/1\] Java stack unavailable: Error: new Throwable threw$/.test(t)));
  assert(w.cleared, 'the Java exception is cleared');
  assert.equal(w.frames, 0, 'local frame popped after a failure');
}
console.log('PASS: load trace — a Java exception is cleared and logged');

{
  // A long stack spans several logcat entries, none over 900 characters.
  const long = 'java.lang.Throwable\n' + Array.from({ length: 60 }, (_, i) => `\tat com.example.Frame${i}.method(Source.java:${i})`).join('\n');
  const w = world({ stack: long });
  const java = texts(w).filter(t => /^load trace 1: core loaded .*Java:/.test(t));
  assert(java.length > 1, 'split into several entries');
  assert(java.every(t => t.length <= 900));
  // A long head (the library path) still fits: the head counts towards 900.
  const path = '/data/app/~~' + 'x'.repeat(24) + '==/com.bethsoft.theelderscrollslegends-' + 'y'.repeat(24) + '==/lib/arm64/libmain.so';
  w.dlopen('android_dlopen_ext', path);
  const loaded = texts(w).filter(t => t.includes(path) && /Java:/.test(t));
  assert(loaded.length > 1 && loaded.every(t => t.length <= 900), 'entries with a long head stay within 900');
  assert(loaded.join(' ').includes('Frame59.method'), 'nothing lost with a long head');
  assert(java.join(' ').includes('Frame0.method') && java.join(' ').includes('Frame59.method'), 'nothing lost');
}
console.log('PASS: load trace — a long stack is split across log entries');
