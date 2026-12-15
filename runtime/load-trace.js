// Who loads the game's libraries (report 153). On a Xiaomi (HyperOS) the game
// process loads libmain.so, and with it our gadget and libil2cpp.so, a second
// time. The game's Java loads "main" in one place only, the static initializer
// of com.unity3d.player.UnityPlayer, so a second load means a second class
// loader of the app in the game process; our own Java runs in :resources. This
// logs the Java stack of each such load, so a report shows what created it:
// the core's own first load right away (this code runs on the main thread,
// inside that load), then each android_dlopen_ext of libmain (the path of
// System.loadLibrary) for a minute, at most 4 times. Diagnostics only: any
// failure is logged and nothing else changes.
// Report 154 (331): native callers crashed the game on Android 14. Frida's
// backtrace and module lookup walk the loaded libraries (dl_iterate_phdr)
// and faulted inside a library load. Only JNI runs inside the hook now, and
// only for libmain; JNI there worked on that phone.
(function () {
  const WATCH = /(^|\/)libmain\.so$/;
  const MAX_TRACES = 4, WATCH_MS = 60000, ENTRY = 900;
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

  const trace = (priority, what) => {
    if (busy || traces >= MAX_TRACES) return;
    busy = true;
    traces++;
    try {
      let stack;
      try { stack = javaStack(); } catch (error) { stack = `Java stack unavailable: ${error}`; }
      say(priority, `load trace ${traces}: ${what}; Java:`, stack);
    } catch (_) {} finally { busy = false; }
  };

  try { trace(4, `core loaded in process ${Process.id}`); } catch (_) {}

  try {
    const libdl = Process.getModuleByName('libdl.so');
    const hook = Interceptor.attach(libdl.getExportByName('android_dlopen_ext'), {
      onEnter(args) {
        try {
          if (busy || traces >= MAX_TRACES || args[0].isNull()) return;
          const path = args[0].readCString();
          if (path && WATCH.test(path)) trace(5, `android_dlopen_ext(${path}) on thread ${Process.getCurrentThreadId()}`);
        } catch (_) {}
      },
    });
    setTimeout(() => { try { hook.detach(); } catch (_) {} }, WATCH_MS);
  } catch (error) { teslRebornLog(5, `load trace: cannot watch dlopen: ${error}`); }
})();
