// Who loads the game's libraries (report 153). On a Xiaomi (HyperOS) the game
// process loads libmain.so, and with it our gadget and libil2cpp.so, a second
// time. The game's Java loads "main" in one place only, the static initializer
// of com.unity3d.player.UnityPlayer, so a second load means a second class
// loader of the app in the game process; our own Java runs in :resources. This
// logs the Java stack (and native callers) of each such load, so a report
// shows what created it: the core's own first load right away (this code runs
// on the main thread, inside that load), then every dlopen of libmain,
// libunity or libil2cpp for a minute, at most a few times. Diagnostics only:
// any failure is logged and nothing else changes.
(function () {
  const WATCH = /(^|\/)(libmain|libunity|libil2cpp)\.so$/;
  // libmain, the load this is for, has its own budget: the other libraries
  // load first and must not use it up.
  const MAX_TRACES = { libmain: 4, other: 6 }, WATCH_MS = 60000, ENTRY = 900;
  const used = { libmain: 0, other: 0 };
  let traces = 0, busy = false;

  // Long text in several logcat lines: one entry keeps 900 characters, head included.
  const say = (priority, head, text) => {
    const CHUNK = Math.max(200, ENTRY - head.length - 12);
    const parts = [];
    let part = '';
    for (const line of String(text).split('\n')) {
      const piece = line.replace(/\s+$/, '').slice(0, CHUNK);
      if (!piece) continue;
      if (part && part.length + piece.length + 3 > CHUNK) { parts.push(part); part = ''; }
      part += (part ? ' | ' : '') + piece.trim();
    }
    if (part) parts.push(part);
    if (!parts.length) parts.push('(empty)');
    parts.forEach((p, i) => teslRebornLog(priority, `${head} [${i + 1}/${parts.length}] ${p}`));
  };

  // The current thread's Java stack through JNI: Log.getStackTraceString(new Throwable()).
  const javaStack = () => {
    const word = Process.pointerSize;
    const art = Process.getModuleByName('libart.so');
    const createdVMs = new NativeFunction(art.getExportByName('JNI_GetCreatedJavaVMs'), 'int', ['pointer', 'int', 'pointer']);
    const vmOut = Memory.alloc(word), count = Memory.alloc(4);
    if (createdVMs(vmOut, 1, count) !== 0 || count.readS32() < 1) return 'no Java VM';
    const vm = vmOut.readPointer();
    const getEnv = new NativeFunction(vm.readPointer().add(6 * word).readPointer(), 'int', ['pointer', 'pointer', 'int']);
    const envOut = Memory.alloc(word);
    if (getEnv(vm, envOut, 0x10006) !== 0) return 'thread not attached to Java';
    const env = envOut.readPointer();
    const jni = (index, result, args) =>
      new NativeFunction(env.readPointer().add(index * word).readPointer(), result, ['pointer'].concat(args));
    const pushFrame = jni(19, 'int', ['int']), popFrame = jni(20, 'pointer', ['pointer']);
    const findClass = jni(6, 'pointer', ['pointer']);
    const getMethod = jni(33, 'pointer', ['pointer', 'pointer', 'pointer']);
    const newObject = jni(30, 'pointer', ['pointer', 'pointer', 'pointer']);
    const getStaticMethod = jni(113, 'pointer', ['pointer', 'pointer', 'pointer']);
    const callStaticObject = jni(116, 'pointer', ['pointer', 'pointer', 'pointer']);
    const exceptionCheck = jni(228, 'uint8', []), exceptionClear = jni(17, 'void', []);
    const utfChars = jni(169, 'pointer', ['pointer', 'pointer']), releaseUtf = jni(170, 'void', ['pointer', 'pointer']);
    const text = Memory.allocUtf8String;
    if (pushFrame(env, 16) !== 0) return 'no JNI local frame';
    try {
      const checked = (what, value) => {
        if (exceptionCheck(env)) { exceptionClear(env); throw Error(`${what} threw`); }
        if (value !== undefined && value.isNull()) throw Error(`${what} returned null`);
        return value;
      };
      const throwableClass = checked('FindClass Throwable', findClass(env, text('java/lang/Throwable')));
      const init = checked('Throwable()', getMethod(env, throwableClass, text('<init>'), text('()V')));
      const throwable = checked('new Throwable', newObject(env, throwableClass, init, NULL));
      const logClass = checked('FindClass Log', findClass(env, text('android/util/Log')));
      const method = checked('getStackTraceString', getStaticMethod(env, logClass, text('getStackTraceString'),
        text('(Ljava/lang/Throwable;)Ljava/lang/String;')));
      const args = Memory.alloc(word);
      args.writePointer(throwable);
      const stack = checked('getStackTraceString()', callStaticObject(env, logClass, method, args));
      const chars = checked('GetStringUTFChars', utfChars(env, stack, NULL));
      try { return chars.readUtf8String(); } finally { releaseUtf(env, stack, chars); }
    } finally { popFrame(env, NULL); }
  };

  const nativeCallers = context => {
    try {
      // Without a context: the current stack, which starts in the JS engine.
      const frames = context ? Thread.backtrace(context, Backtracer.ACCURATE).slice(0, 16) : Thread.backtrace().slice(0, 40);
      return frames.map(address => {
        const m = Process.findModuleByAddress(address);
        return m ? `${m.name}@${m.base}+${address.sub(m.base)}` : `${address}`;
      }).join(' ');
    } catch (error) { return `unavailable: ${error}`; }
  };

  const trace = (priority, kind, what, context) => {
    if (busy || used[kind] >= MAX_TRACES[kind]) return;
    busy = true;
    used[kind]++;
    traces++;
    try {
      let stack;
      try { stack = javaStack(); } catch (error) { stack = `Java stack unavailable: ${error}`; }
      say(priority, `load trace ${traces}: ${what}; Java:`, stack);
      say(priority, `load trace ${traces}: native:`, nativeCallers(context));
    } catch (_) {} finally { busy = false; }
  };

  try { trace(4, 'libmain', `core loaded in process ${Process.id}`, undefined); } catch (_) {}

  try {
    const libdl = Process.getModuleByName('libdl.so');
    const hooks = [];
    for (const name of ['android_dlopen_ext', 'dlopen']) {
      hooks.push(Interceptor.attach(libdl.getExportByName(name), {
        onEnter(args) {
          try {
            if (busy || args[0].isNull()) return;
            const path = args[0].readCString();
            const found = path && WATCH.exec(path);
            if (found) trace(5, found[2] === 'libmain' ? 'libmain' : 'other',
              `${name}(${path}) on thread ${Process.getCurrentThreadId()}`, this.context);
          } catch (_) {}
        },
      }));
    }
    setTimeout(() => { for (const hook of hooks) try { hook.detach(); } catch (_) {} }, WATCH_MS);
  } catch (error) { teslRebornLog(5, `load trace: cannot watch dlopen: ${error}`); }
})();
