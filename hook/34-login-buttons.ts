  // Reborn 1.4.0 login form (TeslRebornPlugin.Patch.Auth.LoginWinPatch):
  // the "forgot username" button goes, "Login" and "Forgot password?" sit in
  // one row, and that button opens the Reborn site's password reset instead
  // of Bethesda.net's. English says "Forgot password?" (the plugin's
  // data/translations/login/en.json).
  section("login button row (Reborn 1.4.0)", () => {
    const loginWin = cls(img, "LoginWin"), awake = loginWin.method("Awake", 0), forgot = loginWin.method("HandleOnPwdForgotPressed", 0);
    const xy = (v, name) => Number(v.field(name).value);
    function arrange(win) {
      const loginBtn = win.field("_loginBtn").value, unameBtn = win.field("_unameForgotBtn").value, pwdBtn = win.field("_pwdForgotBtn").value;
      if (!unityAlive(loginBtn) || !unityAlive(unameBtn) || !unityAlive(pwdBtn)) { log("login buttons: a button is missing"); return; }
      call(call(unameBtn, "get_gameObject"), "SetActive", false);
      const login = call(loginBtn, "get_transform"), pwd = call(pwdBtn, "get_transform"), parent = call(login, "get_parent");
      const loginRect = call(login, "get_rect"), pwdRect = call(pwd, "get_rect"), parentRect = call(parent, "get_rect");
      const size = [xy(loginRect, "m_Width"), xy(loginRect, "m_Height")], size2 = [xy(pwdRect, "m_Width"), xy(pwdRect, "m_Height")];
      const top = xy(call(login, "get_localPosition"), "y") + (0.5 - xy(call(login, "get_pivot"), "y")) * size[1];
      const y = top - (xy(parentRect, "m_YMin") + xy(parentRect, "m_Height") / 2);
      const rowObject = uiNew("LoginButtonRow", parent), row = uiRect(rowObject);
      call(row, "set_anchorMin", vec2(0, 0.5)); call(row, "set_anchorMax", vec2(1, 0.5));
      call(row, "set_sizeDelta", vec2(0, size[1])); call(row, "set_anchoredPosition", vec2(0, y));
      for (const [node, s, first] of [[login, size, true], [pwd, size2, false]] as any[]) {
        node.method("SetParent").overload("UnityEngine.Transform", "System.Boolean").invoke(row, false);
        call(node, "set_anchorMin", vec2(0.5, 0.5)); call(node, "set_anchorMax", vec2(0.5, 0.5));
        call(node, "set_sizeDelta", vec2(s[0], s[1]));
        call(node, first ? "SetAsFirstSibling" : "SetAsLastSibling");
      }
      const layout = uiAdd(rowObject, "UnityEngine.UI.HorizontalLayoutGroup");
      call(layout, "set_childAlignment", uiEnum("UnityEngine.TextAnchor", "MiddleCenter"));
      call(layout, "set_spacing", 24);
      call(layout, "set_childControlWidth", false); call(layout, "set_childControlHeight", true);
      call(layout, "set_childForceExpandWidth", false); call(layout, "set_childForceExpandHeight", true);
      log(`login buttons: one row (${Math.round(size[0])}+${Math.round(size2[0])} wide)`);
    }
    awake.implementation = function () {
      const result = awake.invokeRaw(this.handle);
      try { arrange(this); } catch (error) { log(`login buttons: ${error}`); }
      return result;
    };
    forgot.implementation = function () {
      try {
        ucls("UnityEngine.Application").method("OpenURL", 1).invoke(Il2Cpp.string("https://tesl-reborn.com/#forgot-password"));
        log("login buttons: forgot password opens the Reborn site");
        return;
      } catch (error) { log(`login buttons: forgot password: ${error}`); }
      return forgot.invokeRaw(this.handle);
    };
    const localization = cls(img, "LocalizationManager"), loadLogin = localization.method("LoadLoginTextData", 1);
    loadLogin.implementation = function (language) {
      const result = loadLogin.invokeRaw(this.handle, language);
      try {
        const code = String((call(this, "get_CurrentLanguageCode") as Il2Cpp.String)?.content || "");
        const table = this.field("_loginLocalizedData").value as Il2Cpp.Object;
        if (/^en/i.test(code) && !isNull(table))
          call(table, "set_Item", Il2Cpp.string("login.forgot.password.button"), Il2Cpp.string("Forgot password?"));
      } catch (error) { log(`login buttons: label: ${error}`); }
      return result;
    };
    // Reborn 1.4.0 also forbids cancelling the Bethesda.net sign-in
    // (cancellationAllowed = false). First only see what the game passes.
    const entry = cls(img, "SparkleServices.Subroutine_BNETUsernameAndPasswordAuth").method("EntryPoint", 3);
    hookAttach(entry.virtualAddress, { onEnter(args) { log(`login: sign-in subroutine, cancellationAllowed=${args[0].toInt32() & 1}`); } });
  });
