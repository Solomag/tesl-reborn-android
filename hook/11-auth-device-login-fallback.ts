  // Report 145: after one password login the game links the phone's device
  // ID to the account (bnetDeviceIdMap), and on the next start it signs in by
  // that ID first (bnetDeviceIdLogin). For some accounts the Reborn server
  // answers that with HTTP 500, which the game shows as error 5008
  // (ClientHttpErrorUnknown) with only Retry; reinstalling helped once.
  // A device login that fails on the HTTP level is passed on the way the
  // server answers it for every phone here (checked on a OnePlus 7 Pro):
  // code 15 (BNETAuthInvalidLoginCredentials) with empty data, after which
  // the game asks for the username and password (auto login fills them).
  // 17 (unknown account) is not that answer: the game shows it as an error.
  // Answers of the server itself (a ban, a wrong client version) are left
  // as they are.
  // BEGIN android-ui: device-login-fallback
  const DEVICE_LOGIN_NO_DEVICE_SESSION = 15;
  function deviceLoginFallback(code: number): boolean {
    // 2 HTTPError (no answer: connection refused, timeout), 5000 ClientError,
    // 5008..5037 ClientHttpError* (5008 is any 5xx).
    return code === 2 || code === 5000 || (code >= 5008 && code <= 5037);
  }
  // END android-ui: device-login-fallback

  section("device login fallback", () => {
    const done = nested(img, "SparkleServices.BNETDeviceIdAuth", "<DoAuth>c__AnonStorey1").method("<>m__0", 1);
    done.implementation = function (result) {
      try {
        const field = (result as Il2Cpp.Object).field<any>("resultCode");
        const code = enumVal(field.value);
        if (deviceLoginFallback(code)) {
          const boxed = field.type.class.alloc(); boxed.field("value__").value = DEVICE_LOGIN_NO_DEVICE_SESSION;
          field.value = boxed.unbox();
          log(`device login: failed (${code}); going on to the password login`);
        }
      } catch (error) { log(`device login fallback: ${error}`); }
      return done.invokeRaw(this.handle, result);
    };
  });
