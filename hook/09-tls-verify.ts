  // BEGIN android-ui: tls-verify
  // The game's BestHTTP accepts ANY TLS certificate: the AlternateSSL path is
  // on by default and uses Org.BouncyCastle.Crypto.Tls.AlwaysValidVerifyer,
  // whose IsValid(Uri, X509CertificateStructure[]) just returns true. So on an
  // untrusted network a man-in-the-middle can read the login and session and
  // alter replies. The game code never sets a verifier or turns AlternateSSL
  // off, so the fix lives here.
  //
  // This replaces IsValid with a real check against the device's system trust
  // store plus a hostname match, the way a browser does. The real servers use
  // public CAs (Let's Encrypt, Google Trust Services) with SANs that cover the
  // three hosts, so a genuine connection still passes.
  //
  // IsValid is hooked EARLY, through the exported il2cpp C runtime API, as soon
  // as il2cpp has initialised -- before the game's first HTTPS connection and
  // long before frida-il2cpp-bridge finishes building its metadata. An earlier
  // version hooked only through the bridge, which left the first connections
  // (config.json, the device-id auto-login) on the original accept-any verifier
  // for ~2 s (review finding #3). The method is still resolved by NAME, so a
  // game rebuild cannot silently mis-hook a different address.
  //
  // IMPORTANT, learned from v4.336: this Frida build runs as a plain script
  // with NO Java bridge (no `Java` object), exactly like hook/07. The 336
  // attempt used Java.use/Java.perform, so the verifier never ran and, failing
  // closed, refused every HTTPS request and broke login for everyone. This
  // version talks raw JNI (the hook/07 mechanism) and is built to NEVER repeat
  // that outage:
  //   * ENFORCE gates enforcement. It shipped false (report-only) first: the
  //     real verdict was logged but the original `true` returned, so behaviour
  //     was identical until the verdict was proven on a device. It is now true,
  //     after the log showed the real hosts VALID and a wrong-host cert REJECTed.
  //   * A self-test at install builds the validator once. If the JVM or the
  //     trust store cannot be reached, the validator is marked unavailable and
  //     the hook leaves the pre-existing behaviour (allow) instead of breaking.
  //   * Only a genuine certificate rejection (bad chain, name mismatch) returns
  //     false under ENFORCE. An unexpected JNI/JS error logs loudly and allows,
  //     so a bug in this code can never take connections down the way 336 did.
  (() => {
    // Enforcing: proven on a device first (v4.343 report-only logged the real
    // hosts VALID, v4.344 self-test showed a wrong-host cert REJECTed), so a
    // genuine rejection now returns false. See the note above.
    const ENFORCE = true;

    // ---- raw JNI, no Frida Java bridge (same approach as hook/07) ----
    // JNINativeInterface_ function-table indices (stable across Android); the
    // ones hook/07 uses line up with these.
    //
    // exceptions: "propagate" is required on every call that can run Java or
    // game code. ART handles some SIGSEGVs of its own: compiled Java code has
    // no explicit null checks (and on newer Android no explicit suspend
    // checks), it faults and ART's handler turns the fault into a
    // NullPointerException or a pause for the garbage collector. Frida's
    // default ("steal") takes that signal first and jumps out of the JNI call
    // half-way: a JS "access violation" for us, and a thread ART still counts
    // as running Java, so later calls fail or hang (report 157: endless
    // loading after a match; reproduced with String.contains(null)). The
    // price: a real crash in here is a crash, not a JS error.
    const CALL: any = { exceptions: "propagate" };
    const fns = new Map<string, any>();
    const table = (self: NativePointer, index: number, ret: string, args: string[]) => {
      const at = self.readPointer().add(index * Process.pointerSize).readPointer(), key = `${at}`;
      let f = fns.get(key);
      if (!f) { f = new NativeFunction(at, ret as any, ["pointer", ...args] as any, CALL); fns.set(key, f); }
      return (...rest: any[]) => f(self, ...rest);
    };

    // The process-global JavaVM, cached once found. JNI_GetCreatedJavaVMs
    // returns it from the very start of the process -- before any Unity frame
    // and before il2cpp -- so the validator can be built ahead of the first
    // connection, which is what closes the cold-start window. It lives in
    // libart.so (libnativehelper.so on some builds); a per-module lookup finds
    // it even when a linker namespace hides it from the global lookup. The VM
    // hook/07 captures from the first native frame is used first when present,
    // and Frida's global lookup is the last resort.
    let cachedVm: NativePointer | null = null;
    // Logged once, the first time a VM is resolved (javaVm caches), so the
    // field log shows which source works on a given device.
    const noteVmSource = (source: string) => { try { log(`TLS: JavaVM from ${source}`); } catch (_) {} };
    function tryGetCreatedVms(p: NativePointer | null): NativePointer | null {
      if (!p || p.isNull()) return null;
      try {
        const getVms = new NativeFunction(p, "int", ["pointer", "int", "pointer"]);
        const buf = Memory.alloc(Process.pointerSize), count = Memory.alloc(4);
        if (getVms(buf, 1, count) === 0 && count.readInt() >= 1) {
          const vm = buf.readPointer();
          if (!vm.isNull()) { cachedVm = vm; return vm; }
        }
      } catch (_) {}
      return null;
    }
    function javaVm(): NativePointer | null {
      if (cachedVm && !cachedVm.isNull()) return cachedVm;
      try {
        const shared = unityPlayerLoop.jvm();
        if (shared && !shared.isNull()) { cachedVm = shared; noteVmSource("unity frame"); return shared; }
      } catch (_) {}
      for (const lib of ["libart.so", "libnativehelper.so"]) {
        try {
          const m = Process.findModuleByName(lib);
          const got = m && tryGetCreatedVms(m.findExportByName("JNI_GetCreatedJavaVMs"));
          if (got) { noteVmSource(`JNI_GetCreatedJavaVMs in ${lib}`); return got; }
        } catch (_) {}
      }
      // Frida 17 replaced the null-module lookup with findGlobalExportByName;
      // on some builds it returns null, on others it is the one that works.
      try {
        const g = (Module as any).findGlobalExportByName
          ? (Module as any).findGlobalExportByName("JNI_GetCreatedJavaVMs") : null;
        const got = tryGetCreatedVms(g);
        if (got) { noteVmSource("JNI_GetCreatedJavaVMs (global lookup)"); return got; }
      } catch (_) {}
      return null;
    }

    // A jvalue argument block (8 bytes per argument), zero-initialised, as the
    // Call...MethodA / NewObjectA variants expect.
    function jvals(args: (number | NativePointer)[]) {
      const size = 8 * Math.max(1, args.length);
      const block = Memory.alloc(size);
      block.writeByteArray(new Uint8Array(size)); // never leave a slot uninitialised
      args.forEach((a, i) => { if (typeof a === "number") block.add(8 * i).writeS64(a); else block.add(8 * i).writePointer(a); });
      return block;
    }

    // Runs fn on this thread attached to the VM, inside a local-reference frame.
    // onNoVm() is returned when no JVM/JNIEnv can be obtained (an infrastructure
    // failure, never a certificate rejection).
    function withJni<T>(fn: (j: any) => T, onNoVm: () => T): T {
      const vm = javaVm();
      if (!vm) return onNoVm();
      const out = Memory.alloc(Process.pointerSize);
      const getEnv = table(vm, 6, "int", ["pointer", "int"]);              // GetEnv
      const attach = table(vm, 7, "int", ["pointer", "pointer"]);         // AttachCurrentThreadAsDaemon
      const detach = table(vm, 5, "int", []);                              // DetachCurrentThread
      // If the thread is already attached (il2cpp worker threads are), reuse
      // its JNIEnv and never detach it. Only a thread WE attach must detach on
      // the way out, or ART aborts when that thread later exits.
      let didAttach = false;
      if (getEnv(out, 0x10006) !== 0) {
        if (attach(out, NULL) !== 0) return onNoVm();
        didAttach = true;
      }
      const env = out.readPointer();
      const f = (i: number, ret: string, a: string[]) => table(env, i, ret, a);
      const exCheck = f(228, "uint8", []), exClear = f(17, "void", []);
      const pending = () => exCheck() !== 0;
      const clearEx = () => { if (pending()) { exClear(); return true; } return false; };
      const alloc = Memory.allocUtf8String;

      const findClass = f(6, "pointer", ["pointer"]);
      const getObjClass = f(31, "pointer", ["pointer"]);
      const getMethod = f(33, "pointer", ["pointer", "pointer", "pointer"]);
      const getStatic = f(113, "pointer", ["pointer", "pointer", "pointer"]);
      // Instance methods are called NON-virtually on the object's own class, as
      // hook/07 does: the method id is resolved from GetObjectClass(o) each
      // call, so it always belongs to the concrete class. (The virtual
      // Call<Type>MethodA variants, with ids taken from interfaces/abstract
      // classes, tripped CheckJNI with "use of invalid jobject" in v4.339/340.)
      const callNvObjA = f(66, "pointer", ["pointer", "pointer", "pointer", "pointer"]);
      const callNvBoolA = f(69, "uint8", ["pointer", "pointer", "pointer", "pointer"]);
      const callNvIntA = f(81, "int", ["pointer", "pointer", "pointer", "pointer"]);
      const callNvVoidA = f(93, "void", ["pointer", "pointer", "pointer", "pointer"]);
      const callStaticObjA = f(116, "pointer", ["pointer", "pointer", "pointer"]);
      const newObjA = f(30, "pointer", ["pointer", "pointer", "pointer"]);
      const newGlobal = f(21, "pointer", ["pointer"]);
      // String/array table indices, counted from the confirmed anchors
      // GetFieldID=94, GetJavaVM=219 and ExceptionCheck=228 (hook/07). An
      // earlier off-by-one here (NewStringUTF read as 166 = ReleaseStringChars)
      // produced a garbage jstring and the "invalid jobject" abort in v4.339-342.
      const newStringUtf = f(167, "pointer", ["pointer"]);
      const getUtfChars = f(169, "pointer", ["pointer", "pointer"]);
      const releaseUtfChars = f(170, "void", ["pointer", "pointer"]);
      const newByteArray = f(176, "pointer", ["int"]);
      const setByteRegion = f(208, "void", ["pointer", "int", "int", "pointer"]);
      const newObjectArray = f(172, "pointer", ["int", "pointer", "pointer"]);
      const getObjElem = f(173, "pointer", ["pointer", "int"]);
      const setObjElem = f(174, "void", ["pointer", "int", "pointer"]);

      const need = <R extends NativePointer>(v: R, what: string): R => { if (clearEx() || v.isNull()) throw Error(what); return v; };
      const idOn = (o: NativePointer, name: string, sig: string) => {
        // GetObjectClass(null) aborts under CheckJNI, so reject a null receiver
        // here (caught by the IsValid try, which then allows — never crashes).
        if (!o || o.isNull()) throw Error(`null receiver for ${name}`);
        const c = need(getObjClass(o) as NativePointer, "class of object");
        return { c, id: need(getMethod(c, alloc(name), alloc(sig)) as NativePointer, `method ${name}${sig}`) };
      };
      const pushFrame = f(19, "int", ["int"]);
      const popFrame = f(20, "pointer", ["pointer"]);
      const j = {
        pending, clearEx,
        // A nested local-reference frame, so a loop over many entries cannot
        // overflow the reference table (CheckJNI's limit is ~512).
        frame<T>(body: () => T): T { if ((pushFrame(16) as number) !== 0) throw Error("PushLocalFrame"); try { return body(); } finally { popFrame(NULL); } },
        findClass: (name: string) => need(findClass(alloc(name)) as NativePointer, `class ${name}`),
        staticMethod: (cls: NativePointer, name: string, sig: string) => need(getStatic(cls, alloc(name), alloc(sig)) as NativePointer, `static ${name}${sig}`),
        method: (cls: NativePointer, name: string, sig: string) => need(getMethod(cls, alloc(name), alloc(sig)) as NativePointer, `method ${name}${sig}`),
        callObj: (o: NativePointer, name: string, sig: string, a: (number | NativePointer)[] = []) => { const { c, id } = idOn(o, name, sig); return callNvObjA(o, c, id, jvals(a)) as NativePointer; },
        callBool: (o: NativePointer, name: string, sig: string, a: (number | NativePointer)[] = []) => { const { c, id } = idOn(o, name, sig); return (callNvBoolA(o, c, id, jvals(a)) as number) !== 0; },
        callInt: (o: NativePointer, name: string, sig: string, a: (number | NativePointer)[] = []) => { const { c, id } = idOn(o, name, sig); return callNvIntA(o, c, id, jvals(a)) as number; },
        callVoid: (o: NativePointer, name: string, sig: string, a: (number | NativePointer)[] = []) => { const { c, id } = idOn(o, name, sig); callNvVoidA(o, c, id, jvals(a)); },
        callStaticObj: (cls: NativePointer, m: NativePointer, a: (number | NativePointer)[] = []) => callStaticObjA(cls, m, jvals(a)) as NativePointer,
        newObject: (cls: NativePointer, ctor: NativePointer, a: (number | NativePointer)[] = []) => need(newObjA(cls, ctor, jvals(a)) as NativePointer, "new object"),
        global: (o: NativePointer) => newGlobal(o) as NativePointer,
        str: (s: string) => newStringUtf(alloc(s)) as NativePointer,
        jstr: (o: NativePointer): string => { if (o.isNull()) return ""; const p = getUtfChars(o, NULL) as NativePointer; const s = p.isNull() ? "" : (p.readUtf8String() || ""); releaseUtfChars(o, p); return s; },
        byteArray: (src: NativePointer, len: number) => { const a = need(newByteArray(len) as NativePointer, "byte[]"); if (len > 0) setByteRegion(a, 0, len, src); return a; },
        objectArray: (len: number, cls: NativePointer) => need(newObjectArray(len, cls, NULL) as NativePointer, "object[]"),
        getObjElem: (arr: NativePointer, i: number) => getObjElem(arr, i) as NativePointer,
        setObjElem: (arr: NativePointer, i: number, v: NativePointer) => setObjElem(arr, i, v),
      };
      if ((f(19, "int", ["int"])(64) as number) !== 0) { if (didAttach) detach(); return onNoVm(); } // PushLocalFrame
      try { return fn(j); }
      finally {
        if (pending()) exClear();
        f(20, "pointer", ["pointer"])(NULL); // PopLocalFrame
        if (didAttach) detach();
      }
    }

    // Built once at install and reused (global refs + method ids; bootclasspath
    // classes are never unloaded, so these stay valid).
    let ready = false;
    const G: any = {};
    function setup(j: any): string {
      // Build everything as local references first and promote to global refs
      // only once every step has succeeded, so a failure part-way leaks no
      // global ref (the locals are freed with the frame) and never half-fills G.
      const baisCls = j.findClass("java/io/ByteArrayInputStream");
      const x509Cls = j.findClass("java/security/cert/X509Certificate");
      const baisCtor = j.method(baisCls, "<init>", "([B)V"); // method id (not a ref)

      const CertificateFactory = j.findClass("java/security/cert/CertificateFactory");
      const cfGetInstance = j.staticMethod(CertificateFactory, "getInstance", "(Ljava/lang/String;)Ljava/security/cert/CertificateFactory;");
      const certFactory = j.callStaticObj(CertificateFactory, cfGetInstance, [j.str("X.509")]);
      if (j.clearEx() || certFactory.isNull()) return "CertificateFactory";

      const TrustManagerFactory = j.findClass("javax/net/ssl/TrustManagerFactory");
      const tmfDefault = j.staticMethod(TrustManagerFactory, "getDefaultAlgorithm", "()Ljava/lang/String;");
      const tmfGetInstance = j.staticMethod(TrustManagerFactory, "getInstance", "(Ljava/lang/String;)Ljavax/net/ssl/TrustManagerFactory;");
      const alg = j.callStaticObj(TrustManagerFactory, tmfDefault, []);
      const tmf = j.callStaticObj(TrustManagerFactory, tmfGetInstance, [alg]);
      if (j.clearEx() || tmf.isNull()) return "TrustManagerFactory";
      // init((KeyStore) null) loads the system default trust store.
      j.callVoid(tmf, "init", "(Ljava/security/KeyStore;)V", [NULL]);
      if (j.clearEx()) return "TrustManagerFactory.init";
      const tms = j.callObj(tmf, "getTrustManagers", "()[Ljavax/net/ssl/TrustManager;");
      if (j.clearEx() || tms.isNull()) return "getTrustManagers";
      const tm = j.getObjElem(tms, 0);
      if (tm.isNull()) return "no X509TrustManager";

      // All checks passed: keep the classes, factory and trust manager as global
      // refs (bootclasspath classes are never unloaded, so these stay valid).
      G.ByteArrayInputStream = j.global(baisCls);
      G.X509Certificate = j.global(x509Cls);
      G.baisCtor = baisCtor;
      G.certFactory = j.global(certFactory);
      G.trustManager = j.global(tm);
      return "";
    }

    // Build the validator on first use, when a frame has been drawn and the VM
    // is available. Cheap and idempotent: once ready it just returns true.
    let setupLogged = 0, setupRunning = false;
    function ensureReady(): boolean {
      if (ready) return true;
      if (setupRunning) return false; // another thread is building it right now
      if (!javaVm()) return false; // no frame drawn yet; retry on the next call
      setupRunning = true;
      try {
        const reason = withJni((j) => setup(j), () => "no JVM");
        if (reason === "") { ready = true; log("TLS: validator ready (system trust store)"); }
        else if (++setupLogged <= 3) log(`TLS: validator not ready yet (${reason}); leaving connections as they were`);
      } catch (error) {
        if (++setupLogged <= 3) log(`TLS: validator setup failed (${error}); leaving connections as they were`);
      } finally {
        setupRunning = false;
      }
      return ready;
    }

    // One left-most wildcard label, or an exact match; case-insensitive.
    function hostMatches(host: string, pattern: string): boolean {
      if (!host || !pattern) return false;
      if (pattern === host) return true;
      if (pattern.startsWith("*.")) {
        const base = pattern.slice(2), dot = host.indexOf(".");
        return dot > 0 && host.slice(dot + 1) === base;
      }
      return false;
    }

    // Validate one chain (DER bytes, leaf first) against the system trust store
    // and the host. Returns a verdict; never throws for a rejection.
    // at.stage says how far it got, for the error line.
    function validate(j: any, host: string, ders: { ptr: NativePointer, len: number }[], at: { stage: string }): { valid: boolean, reason: string } {
      const n = ders.length;
      if (n === 0) return { valid: false, reason: "no certificates" };
      const chain = j.objectArray(n, G.X509Certificate);
      let leaf: NativePointer = NULL;
      const GEN_SIG = "(I)Ljava/lang/Object;";
      for (let i = 0; i < n; i++) {
        at.stage = `parsing certificate ${i}`;
        const ba = j.byteArray(ders[i].ptr, ders[i].len);
        const stream = j.newObject(G.ByteArrayInputStream, G.baisCtor, [ba]);
        const cert = j.callObj(G.certFactory, "generateCertificate", "(Ljava/io/InputStream;)Ljava/security/cert/Certificate;", [stream]);
        if (j.clearEx() || cert.isNull()) return { valid: false, reason: `certificate ${i} did not parse` };
        j.setObjElem(chain, i, cert);
        if (i === 0) leaf = cert;
      }
      at.stage = "checking the chain";
      j.callVoid(G.trustManager, "checkServerTrusted", "([Ljava/security/cert/X509Certificate;Ljava/lang/String;)V", [chain, j.str("GENERIC")]);
      if (j.clearEx()) return { valid: false, reason: "chain not trusted by the system store" };

      at.stage = "reading the host names";
      const san = j.callObj(leaf, "getSubjectAlternativeNames", "()Ljava/util/Collection;", []);
      if (j.clearEx()) return { valid: false, reason: "SubjectAlternativeNames read failed" };
      if (san.isNull()) return { valid: false, reason: "certificate has no SubjectAlternativeNames" };
      const it = j.callObj(san, "iterator", "()Ljava/util/Iterator;", []);
      const names: string[] = [];
      while (j.callBool(it, "hasNext", "()Z", [])) {
        // One frame per SAN entry: a certificate with very many names cannot
        // pile up local references and overflow the table.
        const hit = j.frame((): string | null => {
          const entry = j.callObj(it, "next", "()Ljava/lang/Object;", []);
          const typeObj = j.callObj(entry, "get", GEN_SIG, [0]);
          if (typeObj.isNull()) return null;
          if (j.callInt(typeObj, "intValue", "()I", []) !== 2) return null; // 2 = dNSName
          const dns = j.jstr(j.callObj(entry, "get", GEN_SIG, [1])).toLowerCase();
          names.push(dns);
          return hostMatches(host, dns) ? dns : null;
        });
        if (hit) return { valid: true, reason: `trusted, host matches ${hit}` };
      }
      return { valid: false, reason: `host ${host} not in SAN [${names.join(", ")}]` };
    }

    // Log a host's verdict only when it changes, to keep the log readable.
    const lastByHost = new Map<string, string>();
    function tlsLog(host: string, message: string) {
      const key = host || "?";
      if (lastByHost.get(key) === message) return;
      lastByHost.set(key, message);
      if (lastByHost.size > 64) lastByHost.delete(lastByHost.keys().next().value);
      log(`TLS: ${message}`);
    }

    // The check itself failed (not the certificate): the connection is allowed.
    // Counted per host, since a repeat is what a report has to show; the first
    // 20 are logged and then every 50th. It counts as a verdict change, so the
    // next VALID of the host is logged again.
    const errorsByHost = new Map<string, number>();
    function errorOutcome(host: string, stage: string, error: unknown): number {
      const key = host || "?", count = (errorsByHost.get(key) || 0) + 1;
      errorsByHost.set(key, count);
      if (errorsByHost.size > 64) errorsByHost.delete(errorsByHost.keys().next().value);
      if (count <= 20 || count % 50 === 0) tlsLog(host, `error #${count} on ${key} while ${stage} (allowing): ${error}`);
      return 1;
    }

    // A real certificate rejection (1 = allow, 0 = reject), gated on ENFORCE.
    // Returns the uint8 the native IsValid replacement hands back.
    function invalidOutcome(host: string, reason: string): number {
      if (ENFORCE) { tlsLog(host, `REJECT ${host || "?"}: ${reason}`); return 0; }
      tlsLog(host, `would REJECT ${host || "?"}: ${reason} (report-only, allowing)`);
      return 1;
    }

    // ---- il2cpp C runtime API: hook IsValid EARLY, resolved by name ----
    // The old frida-il2cpp-bridge path only installed once the bridge had built
    // its metadata, ~2 s after il2cpp started -- and the game's first HTTPS
    // connections (config.json, then the device-id auto-login) open inside that
    // window, so they used the game's original accept-any verifier (review
    // finding #3, window A). The il2cpp C runtime API (il2cpp_runtime_invoke
    // etc.) is exported and usable the moment il2cpp has initialised, long
    // before the bridge is ready. So we resolve AlwaysValidVerifyer.IsValid by
    // NAME through it (not a fixed address, so a game rebuild cannot silently
    // mis-hook) and replace it then, ahead of the first connection. The host
    // and the DER bytes are read through the same C API; the Java trust-store
    // check (withJni/validate) is unchanged. Everything here fails OPEN on any
    // error: a problem leaves the original behaviour (allow), exactly like the
    // old path, so it can never repeat the 336 outage.
    const ISVALID_RVA = 0x129b2cc; // AlwaysValidVerifyer.IsValid offset in the shipped game

    // IsValid is an 8-byte "return true": `mov w0, #1; ret`
    // (orr w0, wzr, #1 = 0x320003e0, ret = 0xd65f03c0 -> e0 03 00 32 c0 03 5f d6).
    // Replacing it at its EXACT address needs no il2cpp class/assembly registration
    // (unlike resolving it by name), so the hook is in place from il2cpp start even
    // on a device where the class is only registered at the first connection -- that
    // is the cold-start window A the OTA-only name path could not guarantee. To make
    // this safe against a moved address (a future game build), we replace only an
    // address whose 8 bytes are exactly this body; otherwise we fall back to the
    // name resolution below, which can never mis-hook.
    const ISVALID_BODY = [0xe0, 0x03, 0x00, 0x32, 0xc0, 0x03, 0x5f, 0xd6];
    function looksLikeIsValid(addr: NativePointer): boolean {
      try {
        const bytes = new Uint8Array(addr.readByteArray(8) as ArrayBuffer);
        return ISVALID_BODY.every((b, i) => bytes[i] === b);
      } catch (_) { return false; }
    }

    // The build-exact IsValid RVA the Builder derived from the libil2cpp.so it
    // packaged, written into the APK (assets/tesl-reborn/tls.json, covered by the
    // APK signature) so it stays correct across game-binary updates. Read once and
    // cached. Absent on an APK built before this change; ISVALID_RVA (correct for
    // the shipped game) is the fallback, still gated by the byte check above.
    let rvaAssetState: number | null | undefined;
    const rvaAssetNoted = new Set<string>();
    const noteRva = (why: string) => { if (rvaAssetNoted.size < 8 && !rvaAssetNoted.has(why)) { rvaAssetNoted.add(why); try { log(`TLS: IsValid RVA asset ${why}`); } catch (_) {} } };
    // The APK path from libil2cpp's own module path, which is known the instant
    // il2cpp loads -- long before apkPath()'s /proc scan or its Unity fallback are
    // usable. Handles both an extracted lib (.../<dir>/lib/<abi>/libil2cpp.so ->
    // .../<dir>/base.apk) and a lib loaded straight from the APK (.../base.apk!/...).
    function apkFromModule(m: Module): string {
      const p = (m && m.path) || "";
      const bang = p.indexOf(".apk!");
      if (bang >= 0) return p.slice(0, bang + 4);
      const mm = p.match(/^(.*)\/lib\/[^/]+\/[^/]+$/);
      return mm ? `${mm[1]}/base.apk` : "";
    }
    // A minimal, self-contained reader for one small STORED zip entry, using only
    // Frida built-ins (File, DataView). hook/09 must not lean on ZipReader (hook/17)
    // or apkPath/readString (hook/18): the install can run synchronously during the
    // script's own evaluation (il2cpp already up when hook/10 opens the bridge),
    // before those later declarations exist -- which is why reading through them
    // logged "ZipReader not ready" and fell back to the built-in RVA.
    function latin1(buffer: ArrayBuffer): string {
      const bytes = new Uint8Array(buffer);
      let s = "";
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return s;
    }
    function readSmallStoredEntry(apk: string, name: string): ArrayBuffer | null {
      let f: any = null;
      try {
        f = new File(apk, "rb");
        f.seek(0, File.SEEK_END);
        const length = f.tell();
        const tail = Math.min(length, 0x10000);
        if (tail < 22) return null;
        f.seek(length - tail);
        const view = new DataView(f.readBytes(tail));
        let eocd = -1;
        for (let i = tail - 22; i >= 0; i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        if (eocd < 0) return null;
        const count = view.getUint16(eocd + 10, true);
        let at = view.getUint32(eocd + 16, true);
        for (let i = 0; i < count; i++) {
          f.seek(at);
          const head = new DataView(f.readBytes(46));
          if (head.getUint32(0, true) !== 0x02014b50) return null;
          const method = head.getUint16(10, true), size = head.getUint32(24, true);
          const nameLen = head.getUint16(28, true), extraLen = head.getUint16(30, true), commentLen = head.getUint16(32, true);
          const offset = head.getUint32(42, true);
          f.seek(at + 46);
          const entryName = latin1(f.readBytes(nameLen));
          at += 46 + nameLen + extraLen + commentLen;
          if (entryName !== name) continue;
          if (method !== 0 || !(size > 0) || size >= 4096) return null; // a small stored JSON only
          f.seek(offset);
          const lh = new DataView(f.readBytes(30));
          const dataAt = offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
          f.seek(dataAt);
          return f.readBytes(size);
        }
        return null;
      } catch (_) { return null; }
      finally { try { f?.close(); } catch (_) {} }
    }
    function assetIsValidRva(apkHint?: string): number | null {
      if (rvaAssetState !== undefined) return rvaAssetState;
      rvaAssetState = null;
      try {
        const apk = apkHint || (typeof apkPath === "function" ? apkPath() : "");
        if (!apk) { noteRva("skipped: no apk path yet"); rvaAssetState = undefined; return null; } // retry on a later tick
        const bytes = readSmallStoredEntry(apk, "assets/tesl-reborn/tls.json");
        if (!bytes) { noteRva("absent (pre-change APK); using built-in RVA"); return null; }
        const v = JSON.parse(latin1(bytes));
        const n = typeof v.isValidRva === "string" ? Number(v.isValidRva) : v.isValidRva;
        if (Number.isSafeInteger(n) && n > 0) { rvaAssetState = n; noteRva(`0x${n.toString(16)}`); }
        else noteRva("malformed");
      } catch (error) { noteRva(`read failed (${error})`); }
      return rvaAssetState;
    }

    const api: any = {};
    const apiFn = (m: Module, name: string, ret: string, args: string[], options?: any) => {
      const p = m.findExportByName(name);
      if (!p) throw Error(`export ${name} missing`);
      return options ? new NativeFunction(p, ret as any, args as any, options) : new NativeFunction(p, ret as any, args as any);
    };
    let nativeInstalled = false;
    let installFailLogged = false; // report a persistent install failure once, not every tick
    let isValidImpl: NativeCallback<any, any> | null = null; // kept alive for the life of the hook
    const derMethodByClass = new Map<string, NativePointer>();

    // Read a managed System.String as a JS string.
    function readIl2String(str: NativePointer): string {
      if (!str || str.isNull()) return "";
      const len = api.stringLength(str) as number;
      if (len <= 0) return "";
      const chars = api.stringChars(str) as NativePointer;
      return chars.isNull() ? "" : (chars.readUtf16String(len) || "");
    }

    // Invoke a no-argument instance method by MethodInfo*; NULL on a managed
    // exception (treated as an extraction failure, never a rejection).
    function invoke0(method: NativePointer, obj: NativePointer): NativePointer {
      const exc = Memory.alloc(Process.pointerSize);
      exc.writePointer(NULL);
      const r = api.runtimeInvoke(method, obj, NULL, exc) as NativePointer;
      if (!exc.readPointer().isNull()) return NULL;
      return r;
    }

    // Build the replacement for IsValid(Uri, X509CertificateStructure[]):
    // native signature (this, targetUri, certs, MethodInfo*) -> bool.
    function makeImpl(): NativeCallback<any, any> {
      const HDR = 0x20; // Il2CppArray element offset on 64-bit (obj + bounds + max_length)
      return new NativeCallback(function (_self: NativePointer, uri: NativePointer, certs: NativePointer) {
        let host = "";
        const at = { stage: "reading the host" };
        try {
          if (uri && !uri.isNull()) {
            const uriCls = api.objectGetClass(uri) as NativePointer;
            const getHost = api.classGetMethod(uriCls, Memory.allocUtf8String("get_Host"), 0) as NativePointer;
            if (!getHost.isNull()) host = readIl2String(invoke0(getHost, uri)).toLowerCase();
          }
          const n = (certs && !certs.isNull()) ? (api.arrayLength(certs) as number) : 0;
          at.stage = "building the validator";
          if (!ensureReady()) { tlsLog(host, `validator not ready; allowing ${host || "?"}`); return 1; }
          // Extraction/infrastructure failures must fail OPEN (the 336 lesson):
          // only a verdict from validate() on data we actually read may reject.
          // Without a host there is nothing to match the SAN against, and with no
          // certs there is nothing to check, so both allow rather than reject.
          if (!host) { tlsLog(host, `host unavailable; allowing`); return 1; }
          if (n <= 0) { tlsLog(host, `no certificates to check; allowing ${host}`); return 1; }

          const ders: { ptr: NativePointer, len: number }[] = [];
          for (let i = 0; i < n; i++) {
            at.stage = `encoding certificate ${i}`;
            const cert = certs.add(HDR + i * Process.pointerSize).readPointer() as NativePointer;
            if (cert.isNull()) { tlsLog(host, `certificate ${i} unreadable; allowing ${host}`); return 1; }
            const cCls = api.objectGetClass(cert) as NativePointer;
            const ck = `${cCls}`;
            let getDer = derMethodByClass.get(ck);
            if (!getDer) {
              getDer = api.classGetMethod(cCls, Memory.allocUtf8String("GetDerEncoded"), 0) as NativePointer;
              if (getDer.isNull()) { tlsLog(host, `GetDerEncoded missing on certificate ${i}; allowing ${host}`); return 1; }
              derMethodByClass.set(ck, getDer);
            }
            const derArr = invoke0(getDer, cert);
            if (derArr.isNull()) { tlsLog(host, `certificate ${i} did not encode; allowing ${host}`); return 1; }
            // Copy the bytes out of the il2cpp byte[] now: the managed array is
            // not rooted from JS, so il2cpp's GC could free or move it during a
            // later GetDerEncoded or the JNI work; a copy is ours to keep.
            const len = api.arrayLength(derArr) as number;
            const buf = Memory.alloc(Math.max(1, len));
            if (len > 0) Memory.copy(buf, derArr.add(HDR), len);
            ders.push({ ptr: buf, len });
          }

          at.stage = "entering Java";
          const verdict = withJni((j) => validate(j, host, ders, at), () => ({ valid: false, reason: "no JVM", infra: true } as any));
          if ((verdict as any).infra) { tlsLog(host, `infrastructure failure (${verdict.reason}); allowing ${host || "?"}`); return 1; }
          if (verdict.valid) { tlsLog(host, `VALID ${host} (${n} certs): ${verdict.reason}`); return 1; }
          return invalidOutcome(host, verdict.reason);
        } catch (error) {
          // A bug here must never take connections down (the 336 lesson): log
          // loudly and allow. Real rejections return through invalidOutcome.
          return errorOutcome(host, at.stage, error);
        }
      }, "uint8", ["pointer", "pointer", "pointer", "pointer"]);
    }

    // Resolve the il2cpp C API on the chosen module and replace IsValid.
    function installNative(m: Module): boolean {
      if (nativeInstalled) return true;
      try {
        api.runtimeInvoke = apiFn(m, "il2cpp_runtime_invoke", "pointer", ["pointer", "pointer", "pointer", "pointer"], CALL); // runs game code, as in hook/13
        api.classFromName = apiFn(m, "il2cpp_class_from_name", "pointer", ["pointer", "pointer", "pointer"]);
        api.classGetMethod = apiFn(m, "il2cpp_class_get_method_from_name", "pointer", ["pointer", "pointer", "int"]);
        api.objectGetClass = apiFn(m, "il2cpp_object_get_class", "pointer", ["pointer"]);
        api.arrayLength = apiFn(m, "il2cpp_array_length", "uint32", ["pointer"]);
        api.stringChars = apiFn(m, "il2cpp_string_chars", "pointer", ["pointer"]);
        api.stringLength = apiFn(m, "il2cpp_string_length", "int", ["pointer"]);
        api.domainGet = apiFn(m, "il2cpp_domain_get", "pointer", []);
        api.domainAssemblies = apiFn(m, "il2cpp_domain_get_assemblies", "pointer", ["pointer", "pointer"]);
        api.assemblyImage = apiFn(m, "il2cpp_assembly_get_image", "pointer", ["pointer"]);

        // Primary: replace IsValid at its exact address. This needs no il2cpp class
        // or assembly registration, so it is in place from il2cpp start and closes
        // cold-start window A (a first connection that precedes the name lookup
        // succeeding). The byte check guarantees the address really is the
        // return-true IsValid body, so a stale RVA can never mis-hook; if it does
        // not match we drop to the name resolution below.
        const assetRva = assetIsValidRva(apkFromModule(m));
        const rva = assetRva != null ? assetRva : ISVALID_RVA;
        const exact = m.base.add(rva);
        if (looksLikeIsValid(exact)) {
          isValidImpl = makeImpl();
          Interceptor.replace(exact, isValidImpl);
          nativeInstalled = true;
          log(`TLS: IsValid replaced at exact address ${exact} (base ${m.base} + 0x${rva.toString(16)}, ` +
            `${assetRva != null ? "apk asset" : "built-in"} rva); mode ${ENFORCE ? "ENFORCE" : "report-only"}`);
          return true;
        }
        log(`TLS: no return-true body at ${exact} (0x${rva.toString(16)}); resolving IsValid by name instead`);

        // Fallback: find AlwaysValidVerifyer by name across every loaded assembly.
        const domain = api.domainGet() as NativePointer;
        const sizeOut = Memory.alloc(Process.pointerSize);
        const assemblies = api.domainAssemblies(domain, sizeOut) as NativePointer;
        const count = sizeOut.readU64().toNumber();
        const ns = Memory.allocUtf8String("Org.BouncyCastle.Crypto.Tls");
        const nm = Memory.allocUtf8String("AlwaysValidVerifyer");
        let klass: NativePointer = NULL;
        for (let i = 0; i < count && klass.isNull(); i++) {
          const asm = assemblies.add(i * Process.pointerSize).readPointer();
          if (asm.isNull()) continue;
          const image = api.assemblyImage(asm) as NativePointer;
          if (image.isNull()) continue;
          const k = api.classFromName(image, ns, nm) as NativePointer;
          if (!k.isNull()) klass = k;
        }
        if (klass.isNull()) throw Error("AlwaysValidVerifyer not found");
        const method = api.classGetMethod(klass, Memory.allocUtf8String("IsValid"), 2) as NativePointer;
        if (method.isNull()) throw Error("IsValid not found");
        const entry = method.readPointer(); // MethodInfo.methodPointer is at offset 0
        if (entry.isNull()) throw Error("IsValid has no native code");

        isValidImpl = makeImpl();
        Interceptor.replace(entry, isValidImpl);
        nativeInstalled = true;
        log(`TLS: IsValid replaced by name at ${entry} ` +
          `(exact-address check ${entry.equals(exact) ? "ok" : `MISMATCH, expected ${exact}`}); mode ${ENFORCE ? "ENFORCE" : "report-only"}`);
        return true;
      } catch (error) {
        if (!installFailLogged) { installFailLogged = true; log(`TLS: early native install failed (${error}); leaving connections as they were`); }
        return false;
      }
    }

    // The module il2cpp-wait.js settled on, read without tripping the bridge's
    // lazy `module` getter: it sets a plain data property once il2cpp_init has
    // returned, so a data descriptor means il2cpp is up and this is the copy
    // that actually started (right even on the HyperOS double-load).
    const chosenModule = (): Module | null => {
      try {
        const b: any = (globalThis as any).Il2Cpp;
        if (b) { const d = Object.getOwnPropertyDescriptor(b, "module"); if (d && "value" in d && d.value) return d.value as Module; }
      } catch (_) {}
      return null;
    };
    // Primary path: install synchronously the instant il2cpp has initialised,
    // from il2cpp-wait's il2cpp_init onLeave (it calls this once it has settled on
    // the running module, before the bridge builds its metadata and blocks the
    // thread for ~2 s). This is what actually closes the cold-start window: a
    // setInterval only runs AFTER that block, by which time the first connections
    // may already have gone out on the original accept-any verifier.
    (globalThis as any).teslRebornOnIl2cppReady = (m: Module) => {
      try { if (!nativeInstalled) installNative(m); } catch (_) { /* fall back to the timer below */ }
    };

    // Fallback: if that callback never fires (il2cpp found only by polling, or a
    // loader that does not call it), the timer still installs once Il2Cpp.module
    // appears. chosenModule() is non-null only after il2cpp_init has RETURNED, so
    // the runtime is fully initialised before we resolve any class. ~30 s ceiling.
    let installTries = 0;
    const installer = setInterval(() => {
      try {
        const m = chosenModule();
        if (m) {
          if (installNative(m) || ++installTries > 1200) clearInterval(installer);
        } else if (++installTries > 1200) {
          clearInterval(installer);
          log("TLS: il2cpp not seen in time; IsValid not hooked");
        }
      } catch (_) { /* never let the timer throw */ }
    }, 25);

    // Build the validator as early as possible, off a Frida timer, as soon as
    // hook/07 has captured the VM from the first frame. The native hook is in
    // place from il2cpp start, so the one remaining fail-open window is "hooked
    // but VM/validator not built yet"; building ahead shrinks it so the first
    // real connections are checked rather than waved through.
    let eagerTries = 0;
    const eager = setInterval(() => {
      try {
        // The RVA asset is read at install from the module path (apkFromModule),
        // not primed here: this early, no APK path is resolvable yet, and the
        // one small stored-entry read at install costs well under the gap before
        // the first connection (measured ~0.3 s ahead on a device).
        if (ready || ensureReady() || ++eagerTries > 1200) {
          clearInterval(eager);
          if (ready) log("TLS: validator built ahead of connections");
        }
      } catch (_) { /* never let the timer throw; the first-call path still builds it */ }
    }, 50);
  })();
  // END android-ui: tls-verify
