  // TLS certificate verification (security fix).
  //
  // Problem (upstream BestHTTP/BouncyCastle in Assembly-CSharp, not our code):
  // every HTTPS request takes the AlternateSSL path (HTTPManager
  // .UseAlternateSSLDefaultValue == true) and, because the game sets no
  // verifier (HTTPManager.DefaultCertificateVerifyer == null), BestHTTP uses
  //   new AlwaysValidVerifyer()            (HTTPConnection, "UseAlternateSSL")
  // whose IsValid(...) is literally `return true;`. So the client accepts ANY
  // server certificate: an active MITM on the client<->server path reads the
  // login/password and session tokens and can rewrite responses. Confirmed
  // live on 26.12.2026 (STATE.md, "Безопасность: TLS/MITM").
  //
  // Fix (variant A, chosen by the user): replace AlwaysValidVerifyer.IsValid
  // with a real check — validate the presented chain against the Android
  // system trust store (the same CAs a browser uses) and match the hostname.
  // Nothing is pinned, so this survives the server rotating its certificate;
  // tesl-reborn.com's hosts chain to public CAs (Let's Encrypt, Google Trust
  // Services), so a valid connection keeps working and only an untrusted
  // (self-signed MITM) certificate is now rejected.
  //
  // This replaces the method body, so it covers the `new AlwaysValidVerifyer()`
  // fallback used for every request. The dormant SslStream path
  // (HTTPRequest.CallCustomCertificationValidator, used only when a request
  // sets UseAlternateSSL=false — which the game never does) is left as-is and
  // noted here; revisit it if AlternateSSL is ever turned off.
  //
  // Fail-closed: if the check cannot complete, IsValid returns false (the
  // handshake aborts) rather than silently trusting. Because a bug here would
  // block login for everyone, ship to the test channel and confirm on a device
  // (all three hosts: tesl-reborn.com, matchserver, pubsub) before stable.
  section("TLS certificate verification", () => {
    // Flip to false for a log-only soak on the test channel (reports what it
    // WOULD reject without blocking). Keep true in stable.
    const ENFORCE = true;

    const verifyer = cls(img, "Org.BouncyCastle.Crypto.Tls.AlwaysValidVerifyer");

    // One host label matches one wildcard label: *.tesl-reborn.com covers
    // matchserver/pubsub but not a.b.tesl-reborn.com, per RFC 6125.
    function hostMatches(host: string, pattern: string): boolean {
      host = String(host).toLowerCase().replace(/\.$/, "");
      pattern = String(pattern).toLowerCase().replace(/\.$/, "");
      if (!host || !pattern) return false;
      if (pattern.indexOf("*") < 0) return host === pattern;
      if (!pattern.startsWith("*.")) return false;
      const rest = pattern.slice(1); // ".tesl-reborn.com"
      const dot = host.indexOf(".");
      if (dot < 0) return false;
      return host.slice(dot) === rest && host.slice(0, dot).length > 0;
    }

    // Reads a System.Byte[] (Il2Cpp array) into a Java signed-byte array.
    function il2cppBytesToJava(arr: any): any {
      const len = arr.length as number;
      const buf = (arr.elements as NativePointer).readByteArray(len) as ArrayBuffer;
      const view = new Int8Array(buf);
      const js = new Array(len);
      for (let i = 0; i < len; i++) js[i] = view[i];
      return Java.array("byte", js);
    }

    verifyer.method("IsValid").implementation = function (targetUri: any, certs: any) {
      let host = "?";
      try {
        host = String((targetUri as Il2Cpp.Object).method<Il2Cpp.String>("get_Host").invoke());
      } catch (_) { /* host read failure handled below as a reject */ }

      let ok = false, reason = "";
      try {
        if (typeof Java === "undefined" || !Java.available) {
          reason = "Java runtime unavailable";
        } else if (!certs || (certs.length as number) < 1) {
          reason = "empty certificate chain";
        } else {
          Java.perform(() => {
            const CertificateFactory = Java.use("java.security.cert.CertificateFactory");
            const ByteArrayInputStream = Java.use("java.io.ByteArrayInputStream");
            const TrustManagerFactory = Java.use("javax.net.ssl.TrustManagerFactory");
            const X509TrustManager = Java.use("javax.net.ssl.X509TrustManager");
            const X509Certificate = Java.use("java.security.cert.X509Certificate");
            const KeyStore = Java.use("java.security.KeyStore");
            const Integer = Java.use("java.lang.Integer");

            const cf = CertificateFactory.getInstance("X.509");
            const n = certs.length as number;
            const chain = [];
            for (let i = 0; i < n; i++) {
              const der = (certs.get(i) as Il2Cpp.Object).method<Il2Cpp.Array>("GetDerEncoded").invoke();
              const bais = ByteArrayInputStream.$new(il2cppBytesToJava(der));
              chain.push(Java.cast(cf.generateCertificate(bais), X509Certificate));
            }
            const javaChain = Java.array("java.security.cert.X509Certificate", chain);

            // 1) Path validation against the system trust store (+ the app's
            //    Network Security Config, applied by Android's trust manager).
            const tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            tmf.init.overload("java.security.KeyStore").call(tmf, Java.cast(null, KeyStore));
            const tms = tmf.getTrustManagers();
            let x509tm = null;
            for (let i = 0; i < tms.length; i++) {
              try { x509tm = Java.cast(tms[i], X509TrustManager); break; } catch (_) { /* not X509 */ }
            }
            if (!x509tm) { reason = "no system X509 trust manager"; return; }
            // Throws CertificateException if the chain is not trusted.
            x509tm.checkServerTrusted(javaChain, "GENERIC");

            // 2) Hostname match against the leaf (SAN dNSName, else CN).
            const leaf = chain[0];
            let names = [], sawDns = false;
            try {
              const sans = leaf.getSubjectAlternativeNames();
              if (sans) {
                const it = sans.iterator();
                while (it.hasNext()) {
                  const entry = Java.cast(it.next(), Java.use("java.util.List"));
                  const type = Java.cast(entry.get(0), Integer).intValue();
                  if (type === 2) { sawDns = true; names.push(String(entry.get(1))); }
                }
              }
            } catch (_) { /* fall through to CN */ }
            if (!sawDns) {
              const dn = String(leaf.getSubjectX500Principal().getName());
              const m = dn.match(/CN=([^,]+)/i);
              if (m) names.push(m[1]);
            }
            ok = names.some((p) => hostMatches(host, p));
            if (!ok) reason = `hostname ${host} not in [${names.join(", ")}]`;
          });
        }
      } catch (e) {
        reason = `check failed: ${e}`; // untrusted chain or an unexpected error
      }

      if (!ok) {
        log(`TLS: REJECT ${host} (${reason})${ENFORCE ? "" : " [log-only, allowing]"}`);
        return ENFORCE ? false : true;
      }
      return true;
    };
    log("TLS certificate verification installed (system trust store + hostname)");
  });
