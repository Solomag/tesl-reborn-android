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
  // IMPORTANT, learned from v4.336: this Frida build runs as a plain script
  // with NO Java bridge (no `Java` object), exactly like hook/07. The 336
  // attempt used Java.use/Java.perform, so the verifier never ran and, failing
  // closed, refused every HTTPS request and broke login for everyone. This
  // version talks raw JNI (the hook/07 mechanism) and is built to NEVER repeat
  // that outage:
  //   * ENFORCE starts false (report-only): the real verdict is logged but the
  //     original `true` is returned, so behaviour is identical to today until
  //     the verdict is proven correct on a device. Flip to true only after
  //     the log shows the three real hosts VALID and a MITM cert REJECTed.
  //   * A self-test at install builds the validator once. If the JVM or the
  //     trust store cannot be reached, the validator is marked unavailable and
  //     the hook leaves the pre-existing behaviour (allow) instead of breaking.
  //   * Only a genuine certificate rejection (bad chain, name mismatch) returns
  //     false under ENFORCE. An unexpected JNI/JS error logs loudly and allows,
  //     so a bug in this code can never take connections down the way 336 did.
  (() => {
    // Report-only until a device run proves the verdict. See the note above.
    const ENFORCE = false;

    // ---- raw JNI, no Frida Java bridge (same approach as hook/07) ----
    // JNINativeInterface_ function-table indices (stable across Android); the
    // ones hook/07 uses line up with these.
    const fns = new Map<string, any>();
    const table = (self: NativePointer, index: number, ret: string, args: string[]) => {
      const at = self.readPointer().add(index * Process.pointerSize).readPointer(), key = `${at}`;
      let f = fns.get(key);
      if (!f) { f = new NativeFunction(at, ret as any, ["pointer", ...args] as any); fns.set(key, f); }
      return (...rest: any[]) => f(self, ...rest);
    };

    // The process-global JavaVM, cached once found. On this build
    // JNI_GetCreatedJavaVMs is not an exported symbol, so the reliable source
    // is the VM hook/07 captures from the first native frame; it is null until
    // a frame has been drawn, which is why the validator is built lazily (see
    // ensureReady), not at install.
    let cachedVm: NativePointer | null = null;
    function javaVm(): NativePointer | null {
      if (cachedVm && !cachedVm.isNull()) return cachedVm;
      try {
        const shared = unityPlayerLoop.jvm();
        if (shared && !shared.isNull()) { cachedVm = shared; return shared; }
      } catch (_) {}
      try {
        const p = Module.findExportByName(null, "JNI_GetCreatedJavaVMs");
        if (p) {
          const getVms = new NativeFunction(p, "int", ["pointer", "int", "pointer"]);
          const buf = Memory.alloc(Process.pointerSize), count = Memory.alloc(4);
          if (getVms(buf, 1, count) === 0 && count.readInt() >= 1) {
            const vm = buf.readPointer();
            if (!vm.isNull()) { cachedVm = vm; return vm; }
          }
        }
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
      if (getEnv(out, 0x10006) !== 0 && attach(out, NULL) !== 0) return onNoVm();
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
        const c = need(getObjClass(o) as NativePointer, "class of object");
        return { c, id: need(getMethod(c, alloc(name), alloc(sig)) as NativePointer, `method ${name}${sig}`) };
      };
      const j = {
        pending, clearEx,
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
      if ((f(19, "int", ["int"])(64) as number) !== 0) return onNoVm(); // PushLocalFrame
      try { return fn(j); }
      finally { if (pending()) exClear(); f(20, "pointer", ["pointer"])(NULL); } // PopLocalFrame
    }

    // Built once at install and reused (global refs + method ids; bootclasspath
    // classes are never unloaded, so these stay valid).
    let ready = false;
    const G: any = {};
    // TEMPORARY step diagnostics (removed once the validator is proven): logs
    // each setup step and the pointer it produced, so a CheckJNI abort points
    // at the exact failing reference.
    let dbgN = 0;
    const dbg = (m: string) => { if (dbgN < 40) { dbgN++; log(`TLS/dbg: ${m}`); } };
    const P = (x: NativePointer) => (x && !x.isNull() ? x.toString() : "null");
    function setup(j: any): string {
      dbg("setup start");
      // Classes used to build objects (array element type, stream ctor) are
      // kept as global refs; methods are resolved per call on the concrete
      // object's class, so no instance method ids are cached.
      G.ByteArrayInputStream = j.global(j.findClass("java/io/ByteArrayInputStream"));
      G.X509Certificate = j.global(j.findClass("java/security/cert/X509Certificate"));
      G.baisCtor = j.method(G.ByteArrayInputStream, "<init>", "([B)V");
      dbg(`BAIS ctor ${P(G.baisCtor)}`);

      // Probe the string round-trip: confirms NewStringUTF/GetStringUTFChars
      // indices on this runtime before relying on them.
      try { const s = j.str("X.509"); dbg(`str probe ${P(s)} -> "${j.jstr(s)}"`); } catch (e) { dbg(`str probe threw ${e}`); }

      const CertificateFactory = j.findClass("java/security/cert/CertificateFactory");
      dbg(`CF class ${P(CertificateFactory)}`);
      const cfGetInstance = j.staticMethod(CertificateFactory, "getInstance", "(Ljava/lang/String;)Ljava/security/cert/CertificateFactory;");
      dbg(`CF getInstance id ${P(cfGetInstance)}`);
      const cf0 = j.callStaticObj(CertificateFactory, cfGetInstance, [j.str("X.509")]);
      dbg(`CF instance ${P(cf0)} exc=${j.pending()}`);
      G.certFactory = j.global(cf0);
      if (j.clearEx() || G.certFactory.isNull()) return "CertificateFactory";
      dbg(`certFactory ${P(G.certFactory)}`);

      const TrustManagerFactory = j.findClass("javax/net/ssl/TrustManagerFactory");
      const tmfDefault = j.staticMethod(TrustManagerFactory, "getDefaultAlgorithm", "()Ljava/lang/String;");
      const tmfGetInstance = j.staticMethod(TrustManagerFactory, "getInstance", "(Ljava/lang/String;)Ljavax/net/ssl/TrustManagerFactory;");
      const alg = j.callStaticObj(TrustManagerFactory, tmfDefault, []);
      dbg(`alg ${P(alg)} = "${j.jstr(alg)}"`);
      const tmf = j.callStaticObj(TrustManagerFactory, tmfGetInstance, [alg]);
      if (j.clearEx() || tmf.isNull()) return "TrustManagerFactory";
      dbg(`tmf ${P(tmf)}`);
      // init((KeyStore) null) loads the system default trust store.
      j.callVoid(tmf, "init", "(Ljava/security/KeyStore;)V", [NULL]);
      if (j.clearEx()) return "TrustManagerFactory.init";
      dbg("init done");
      const tms = j.callObj(tmf, "getTrustManagers", "()[Ljavax/net/ssl/TrustManager;");
      if (j.clearEx() || tms.isNull()) return "getTrustManagers";
      dbg(`tms ${P(tms)}`);
      G.trustManager = j.global(j.getObjElem(tms, 0));
      if (G.trustManager.isNull()) return "no X509TrustManager";
      dbg(`trustManager ${P(G.trustManager)}`);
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
    function validate(j: any, host: string, ders: { ptr: NativePointer, len: number }[]): { valid: boolean, reason: string } {
      const n = ders.length;
      if (n === 0) return { valid: false, reason: "no certificates" };
      const chain = j.objectArray(n, G.X509Certificate);
      let leaf: NativePointer = NULL;
      const GEN_SIG = "(I)Ljava/lang/Object;";
      for (let i = 0; i < n; i++) {
        const ba = j.byteArray(ders[i].ptr, ders[i].len);
        const stream = j.newObject(G.ByteArrayInputStream, G.baisCtor, [ba]);
        const cert = j.callObj(G.certFactory, "generateCertificate", "(Ljava/io/InputStream;)Ljava/security/cert/Certificate;", [stream]);
        if (j.clearEx() || cert.isNull()) return { valid: false, reason: `certificate ${i} did not parse` };
        j.setObjElem(chain, i, cert);
        if (i === 0) leaf = cert;
      }
      j.callVoid(G.trustManager, "checkServerTrusted", "([Ljava/security/cert/X509Certificate;Ljava/lang/String;)V", [chain, j.str("GENERIC")]);
      if (j.clearEx()) return { valid: false, reason: "chain not trusted by the system store" };

      const san = j.callObj(leaf, "getSubjectAlternativeNames", "()Ljava/util/Collection;", []);
      if (j.clearEx()) return { valid: false, reason: "SubjectAlternativeNames read failed" };
      if (san.isNull()) return { valid: false, reason: "certificate has no SubjectAlternativeNames" };
      const it = j.callObj(san, "iterator", "()Ljava/util/Iterator;", []);
      const names: string[] = [];
      while (j.callBool(it, "hasNext", "()Z", [])) {
        const entry = j.callObj(it, "next", "()Ljava/lang/Object;", []);
        const typeObj = j.callObj(entry, "get", GEN_SIG, [0]);
        if (typeObj.isNull()) continue;
        if (j.callInt(typeObj, "intValue", "()I", []) !== 2) continue; // 2 = dNSName
        const dns = j.jstr(j.callObj(entry, "get", GEN_SIG, [1])).toLowerCase();
        names.push(dns);
        if (hostMatches(host, dns)) return { valid: true, reason: `trusted, host matches ${dns}` };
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

    section("TLS certificate verification", () => {
      const verifyer = cls(img, "Org.BouncyCastle.Crypto.Tls.AlwaysValidVerifyer");

      // Replace IsValid in every case, so report-only telemetry is collected.
      // The validator is built lazily on the first call (ensureReady), because
      // the VM is only available once a frame has been drawn. Enforcement is
      // gated on both ENFORCE and a ready validator.
      verifyer.method("IsValid").implementation = function (targetUri: any, certs: any) {
        let host = "";
        try {
          host = isNull(targetUri) ? "" : String(call(targetUri, "get_Host")?.content ?? "").toLowerCase();
          const n = certs ? Number(certs.length) : 0;
          if (!ensureReady()) { tlsLog(host, `validator not ready; allowing ${host || "?"}`); return true; }

          const ders: { ptr: NativePointer, len: number }[] = [];
          for (let i = 0; i < n; i++) {
            const der = call(certs.get(i), "GetDerEncoded");
            if (isNull(der)) return invalidOutcome(host, `certificate ${i} had no encoding`);
            ders.push({ ptr: der.elements.handle, len: Number(der.length) });
          }

          const verdict = withJni((j) => validate(j, host, ders), () => ({ valid: false, reason: "no JVM", infra: true } as any));
          if ((verdict as any).infra) { tlsLog(host, `infrastructure failure (${verdict.reason}); allowing ${host || "?"}`); return true; }
          if (verdict.valid) { tlsLog(host, `VALID ${host} (${n} certs): ${verdict.reason}`); return true; }
          return invalidOutcome(host, verdict.reason);
        } catch (error) {
          // A bug here must never take connections down (the 336 lesson): log
          // loudly and allow. Real rejections return through invalidOutcome.
          tlsLog(host, `error on ${host || "?"} (allowing): ${error}`);
          return true;
        }
      };

      function invalidOutcome(host: string, reason: string): boolean {
        if (ENFORCE) { tlsLog(host, `REJECT ${host || "?"}: ${reason}`); return false; }
        tlsLog(host, `would REJECT ${host || "?"}: ${reason} (report-only, allowing)`);
        return true;
      }

      log(`TLS: IsValid hooked; mode ${ENFORCE ? "ENFORCE" : "report-only"}, validator builds on first connection`);
    });
  })();
  // END android-ui: tls-verify
