// One loader and one core per process (reports 148-150: the gadget loaded twice).
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const guard = fs.readFileSync('runtime/process-guard.js', 'utf8');
const engine = fs.readFileSync('runtime/update-engine.js', 'utf8');
const glue = fs.readFileSync('runtime/loader-glue.js', 'utf8');
const tinyCore = '// TESL-REBORN-ANDROID-CORE v1\nglobalThis.coreRuns = (globalThis.coreRuns || 0) + 1; globalThis.TeslRebornUpdater?.ready();';
const embedded = { code: tinyCore, meta: { schema: 1, format: 'tesl-reborn-hook-v1', loaderApi: 1, gameVersionCode: 11009, abi: 'arm64-v8a',
  revision: 5, version: 'test-5', bytes: Buffer.byteLength(tinyCore), sha256: crypto.createHash('sha256').update(tinyCore).digest('hex') } };
const modules = [{ name: 'libmain.so', base: '0x7000', path: '/data/app/x/lib/arm64/libmain.so' },
  { name: 'libgadget.so', base: '0x8000', path: '/data/app/x/lib/arm64/libgadget.so' },
  { name: 'libc.so', base: '0x9000', path: '/apex/libc.so' }];
// /proc/self/maps: the gadget at two bases (offset 0), a later segment, and a line split across reads.
const MAPS = ['7000-7100 r-xp 00000000 fd:01 11 /data/app/x/lib/arm64/libmain.so',
  '7100-7200 r--p 00001000 fd:01 11 /data/app/x/lib/arm64/libmain.so',
  '8000-8100 r--p 00000000 fd:01 12 /data/app/x/lib/arm64/libgadget.so',
  '8100-8200 r-xp 00010000 fd:01 12 /data/app/x/lib/arm64/libgadget.so',
  'a000-a100 r--p 00000000 fd:01 13 /system/lib64/libc.so',
  'c000-c100 rw-p 00000000 00:00 0 [anon:\xfe\xff]',
  'b000-b100 r--p 00000000 fd:01 14 /data/data/y/libgadget.so', ''].join('\n');
const pointer = value => ({ isNull: () => value === null, readUtf8String: () => value });

// One "gadget copy": its own JS realm, sharing the process environment, disk and logcat.
function copy(proc) {
  const logs = [], calls = [];
  const natives = { getenv: name => pointer(proc.env.has(name) ? proc.env.get(name) : null),
    setenv: (name, value) => { proc.env.set(name, value); return 0; },
    __android_log_write: (priority, tag, text) => { proc.logcat.push([priority, tag, text]); return 0; },
    read: (fd, buffer) => {
      const chunk = MAPS.slice(buffer.at, buffer.at + 100); buffer.at += chunk.length; buffer.text = chunk;
      return chunk.length;
    },
    mkdir: () => 0, open: () => 3, fsync: () => 0, close: () => 0, getuid: () => 10123,
    rename: (a, b) => { proc.disk.set(b, proc.disk.get(a)); proc.disk.delete(a); return 0; } };
  const c = { escape: undefined, unescape: undefined, console: { log: x => logs.push(x) },
    Process: { id: proc.pid, getModuleByName: () => ({ getExportByName: name => name }), enumerateModules: () => modules },
    Memory: { allocUtf8String: x => x, alloc: () => ({ at: 0, text: '', readByteArray() { return Uint8Array.from(Buffer.from(this.text, 'latin1')).buffer; } }) }, NativeFunction: function (name) { return natives[name]; },
    Checksum: { compute: (_, s) => crypto.createHash('sha256').update(s).digest('hex') },
    File: class {
      constructor(path, mode) { this.path = path; this.pos = 0; if (mode === 'rb' && !proc.disk.has(path)) throw Error('not found'); if (mode === 'wb') proc.disk.set(path, ''); }
      seek(offset, whence) { this.pos = whence === 2 ? Buffer.byteLength(proc.disk.get(this.path)) : offset; }
      tell() { return this.pos; } readText() { return proc.disk.get(this.path); } write(x) { proc.disk.set(this.path, x); } flush() {} close() {}
    },
    Script: { evaluate: (name, source) => { calls.push(name); return vm.runInContext(source, c); } } };
  vm.createContext(c);
  return { c, logs, calls };
}
const newProcess = pid => ({ pid, env: new Map(), disk: new Map(), logcat: [] });
const runLoader = proc => { const g = copy(proc); vm.runInContext(guard + '\n' + engine + '\n' + glue.replace('__EMBEDDED_RELEASE__', JSON.stringify(embedded)), g.c); return g; };
const runCore = (proc, core) => { const g = copy(proc); vm.runInContext(`(function(){\n${core}\n})();`, g.c); return g; };
const statePath = '/data/user/0/com.bethsoft.theelderscrollslegends/files/tesl-reborn-updater/state.json';

// Loader: the second copy in the same process neither evaluates a core nor touches the updater state.
{
  const proc = newProcess(4242);
  const first = runLoader(proc);
  assert.equal(first.calls.length, 1); assert.equal(first.c.coreRuns, 1);
  assert.equal(proc.env.get('TESL_REBORN_LOADER'), '4242');
  const state = proc.disk.get(statePath);
  const second = runLoader(proc);
  assert.equal(second.calls.length, 0); assert.equal(second.c.coreRuns, undefined);
  assert.equal(second.c.TeslRebornUpdater, undefined);
  assert.equal(proc.disk.get(statePath), state, 'the second loader changed the updater state');
  const warnings = proc.logcat.filter(([p, tag]) => p === 5 && tag === 'tesl-hook').map(x => x[2]);
  assert(warnings.some(x => /loader: second copy in process 4242/.test(x)));
  assert(warnings.some(x => /libgadget\.so at 0x8000 \/data\/app\/x\/lib\/arm64\/libgadget\.so/.test(x)));
  assert(warnings.some(x => /libgadget\.so at 0xb000 \/data\/data\/y\/libgadget\.so/.test(x)), 'second gadget load from maps');
  assert.equal(warnings.filter(x => /module libgadget/.test(x)).length, 2);
  assert.equal(warnings.filter(x => /module libmain/.test(x)).length, 1, 'one line per load, enumerateModules adds no duplicate');
  assert(warnings.some(x => /libmain\.so/.test(x)));
  assert(!warnings.some(x => /libc\.so/.test(x)));
  assert(proc.logcat.some(([p, , t]) => p === 4 && /loader: first copy in process 4242/.test(t)));
  // A mark inherited from another pid (a child process) is not a second copy.
  const child = newProcess(5000); child.env.set('TESL_REBORN_LOADER', '4242');
  assert.equal(runLoader(child).calls.length, 1);
  assert.equal(child.env.get('TESL_REBORN_LOADER'), '5000');
}
console.log('PASS: a second loader copy in the process neither boots the updater nor evaluates a core');

// Core (an older APK loader has no guard): the second core returns before running anything else.
{
  const built = fs.readFileSync('runtime/core.js', 'utf8');
  const head = built.slice(0, built.indexOf("if (teslRebornSecondCopy('TESL_REBORN_CORE', 'core')) return;\n"));
  assert(head.length > 0 && head.startsWith('// TESL-REBORN-ANDROID-CORE v1\n') && head.includes('function teslRebornSecondCopy'),
    'runtime/core.js must open with the process guard (npm run build)');
  // The guard line, then a marker standing in for the rest of the core.
  const core = head + "if (teslRebornSecondCopy('TESL_REBORN_CORE', 'core')) return;\nglobalThis.coreBody = true;";
  const proc = newProcess(77);
  assert.equal(runCore(proc, core).c.coreBody, true);
  assert.equal(proc.env.get('TESL_REBORN_CORE'), '77');
  const second = runCore(proc, core);
  assert.equal(second.c.coreBody, undefined);
  assert(proc.logcat.some(([p, , t]) => p === 5 && /core: second copy in process 77/.test(t)));
  // The loader and core marks are separate: the first core still runs after its loader.
  const fresh = newProcess(78); fresh.env.set('TESL_REBORN_LOADER', '78');
  assert.equal(runCore(fresh, core).c.coreBody, true);
  // Without getenv (or with any guard error) the copy runs, as before the guard.
  const broken = copy(newProcess(79)); broken.c.Process.getModuleByName = () => { throw Error('no libc'); };
  vm.runInContext(`(function(){\n${core}\n})();`, broken.c);
  assert.equal(broken.c.coreBody, true);
}
console.log('PASS: a second core copy in the process returns before installing hooks; guard errors fall back to loading');
