// One copy per process (reports 148-150). On some phones (a Xiaomi on HyperOS)
// the gadget, with this loader and core, loads into the game process a second
// time. Both copies then hook the same functions, il2cpp never attaches and the
// game runs unpatched. The first copy marks the process in its environment
// (libc setenv, shared by every copy); a later copy in the same process logs
// where it was loaded from and returns true, so its caller stops before it
// changes anything. The pid keeps a mark inherited by a child process from
// counting. Any failure here lets the copy run, as before this guard.

// Every load of a library: the mapping at file offset 0 starts each one (the
// same file loaded twice shows twice). Frida leaves its own gadget out of
// enumerateModules, and on the phone of reports 148-152 its module list may
// miss loads, so this reads /proc/self/maps itself. pattern matches the path.
// Throws when maps cannot be read.
function teslRebornLoads(pattern) {
  const libc = Process.getModuleByName('libc.so');
  const open = new NativeFunction(libc.getExportByName('open'), 'int', ['pointer', 'int']);
  const read = new NativeFunction(libc.getExportByName('read'), 'long', ['int', 'pointer', 'ulong']);
  const close = new NativeFunction(libc.getExportByName('close'), 'int', ['int']);
  const fd = open(Memory.allocUtf8String('/proc/self/maps'), 0);
  if (fd < 0) throw Error('cannot open /proc/self/maps');
  const loads = [];
  const size = 65536, buffer = Memory.alloc(size);
  let rest = '';
  try {
    for (let n; (n = Number(read(fd, buffer, size))) > 0;) {
      // Bytes, not UTF-8: maps may hold any byte, and a chunk may end
      // inside a character. Paths that matter here are ASCII.
      const bytes = new Uint8Array(buffer.readByteArray(n));
      let text = '';
      for (let i = 0; i < bytes.length; i += 4096)
        text += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const found = /^([0-9a-f]+)-\S+\s+\S+\s+0+\s+\S+\s+\S+\s+(\/\S+)$/.exec(line);
        if (found && pattern.test(found[2]))
          loads.push({ name: found[2].slice(found[2].lastIndexOf('/') + 1), base: `0x${found[1]}`, path: found[2] });
      }
    }
  } finally { close(fd); }
  return loads;
}

let teslRebornLogWrite;
function teslRebornLog(priority, text) {
  try { console.log(`[tesl-hook] ${text}`); } catch (_) {}
  try {
    if (teslRebornLogWrite === undefined) {
      teslRebornLogWrite = null;
      teslRebornLogWrite = new NativeFunction(Process.getModuleByName('liblog.so').getExportByName('__android_log_write'),
        'int', ['int', 'pointer', 'pointer']);
    }
    if (teslRebornLogWrite)
      teslRebornLogWrite(priority, Memory.allocUtf8String('tesl-hook'), Memory.allocUtf8String(String(text).slice(0, 900)));
  } catch (_) {}
}

function teslRebornSecondCopy(variable, what) {
  try {
    if (globalThis.__teslRebornGuarded && globalThis.__teslRebornGuarded[variable]) return false;
    const libc = Process.getModuleByName('libc.so');
    const getenv = new NativeFunction(libc.getExportByName('getenv'), 'pointer', ['pointer']);
    const setenv = new NativeFunction(libc.getExportByName('setenv'), 'int', ['pointer', 'pointer', 'int']);
    const log = teslRebornLog;
    const modules = priority => {
      const seen = new Set();
      const report = (name, base, path) => {
        const key = String(base).replace(/^0x0*/, '');
        if (seen.has(key)) return;
        seen.add(key);
        log(priority, `${what}: module ${name} at ${base} ${path}`);
      };
      try {
        for (const load of teslRebornLoads(/libgadget|libmain|libhook/)) report(load.name, load.base, load.path);
      } catch (error) { log(priority, `${what}: maps unavailable: ${error}`); }
      try {
        for (const m of Process.enumerateModules())
          if (/libgadget|libmain|libhook/.test(m.name)) report(m.name, m.base, m.path);
      } catch (error) { log(priority, `${what}: modules unavailable: ${error}`); }
    };
    const pid = String(Process.id);
    const name = Memory.allocUtf8String(variable);
    const found = getenv(name);
    if (!found.isNull() && found.readUtf8String() === pid) {
      log(5, `${what}: second copy in process ${pid}; not loading it`);
      modules(5);
      return true;
    }
    setenv(name, Memory.allocUtf8String(pid), 1);
    // A core this same copy evaluates again (none does today) is not a second copy.
    (globalThis.__teslRebornGuarded = globalThis.__teslRebornGuarded || {})[variable] = true;
    log(4, `${what}: first copy in process ${pid}`);
    modules(4);
  } catch (error) {
    try { console.log(`[tesl-hook] ${what}: process guard failed: ${error}`); } catch (_) {}
  }
  return false;
}
