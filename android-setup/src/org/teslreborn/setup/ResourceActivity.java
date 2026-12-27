package org.teslreborn.setup;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.widget.*;
import java.io.*;
import java.net.URL;
import java.util.*;
import java.util.concurrent.*;
import java.util.zip.ZipFile;
import org.json.*;

/** Runs before Unity: resources can be installed without a game login or ADB. */
public class ResourceActivity extends Activity {
  private static final String[] CODES = {
    "system", "en_us", "de_de", "es_es", "es_mx", "fr_fr", "it_it", "pl_pl", "pt_br", "ru_ru",
    "tr_tr", "zh_cn"
  };
  private static final String[] LABELS = {
    "Phone system language",
    "English",
    "Deutsch",
    "Español",
    "Español (México)",
    "Français",
    "Italiano",
    "Polski",
    "Português (Brasil)",
    "Русский",
    "Türkçe",
    "简体中文"
  };
  /** Text-only languages: the game runs in English and the hook swaps the text and font in. */
  static String packCode(String code) { return "zh_cn".equals(code) ? "en_us" : code; }
  static String overlayCode(String code) { return "zh_cn".equals(code) ? code : ""; }
  private ExecutorService worker = Executors.newSingleThreadExecutor();
  private PackInstaller installer;
  private JSONObject setup;
  private EditText address, token;
  private TextView status, connectionHint;
  private String requestedLanguage;
  private Spinner language;
  private Button launch, download, embedded, remove;
  private final List<Button> actions = new ArrayList<>();
  private Spinner uiLanguage;
  private String uiCode = "en_us";
  private File obbFile;
  private boolean initialized = false;
  private boolean dataChanged = false;
  /** Frame rate, resolution and the FPS counter are read when the game starts. */
  private boolean graphicsChanged = false;
  private boolean busy = false;
  private Future<?> catalogTask;
  private int catalogGeneration;
  private Button cancelConnection;
  private File root;

  @Override
  public SharedPreferences getPreferences(int mode) {
    return getSharedPreferences(ResourceActivity.class.getName(), mode);
  }

  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    DiagnosticsActivity.installShortcut(this);
    int background = this instanceof LanguageActivity ? 0xff000000 : 0xff171b22;
    getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(background));
    getWindow().setStatusBarColor(background);
    getWindow().setNavigationBarColor(background);
    View decor = getWindow().getDecorView();
    decor.setSystemUiVisibility(
        decor.getSystemUiVisibility()
            & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
    try {
      root = getExternalFilesDir(null);
      if (root == null) throw new IOException("App storage is unavailable");
      File downloads = new File(getFilesDir(), "tesl-resource-downloads");
      PackInstaller.migrateDownloads(new File(getCacheDir(), "tesl-resource-downloads"), downloads);
      installer = new PackInstaller(root, downloads, this::message);
      try (InputStream in = getAssets().open("tesl-reborn/setup.json")) {
        setup = new JSONObject(new String(PackInstaller.read(in, 256 * 1024), "UTF-8"));
      }
      PackInstaller.writeJson(new File(root, "tesl-reborn-setup.json"), new JSONObject()
          .put("api", 1).put("debugInput", "android-key-events")
          .put("androidBuild", setup.optInt("androidBuild", 50)).put("apkLevel", ApkLevel.LEVEL).put("languageTransition", true)
              .putOpt("builder", setup.optJSONObject("builder")));
      UpdateConfig.ensure(root, setup.optString("hookFeed", ""));
      obbFile = new File(getObbDir(), "main.11009." + getPackageName() + ".obb");
      uiCode = getPreferences(0).getString("uiLanguage", "en_us");
      applyLink(getIntent());
      // Route before inflating the setup UI. Normal launches never draw it
      // when the selected data is present; explicit Game data links still do.
      if (readyFor(selected()) && (getIntent().getData() == null || applyRequested())) {
        launchGame();
        return;
      }
      buildUi();
      applyLink(getIntent());
      initialized = true;
      refresh();
      if (chooseLanguageRequested()) showLanguageChoice();
      else if (setup.getJSONArray("embeddedPacks").length() > 0 && !ready()) installEmbedded();

    } catch (Exception e) {
      DiagnosticsArchive.nativeError(getFilesDir(), e);
      new AlertDialog.Builder(this)
          .setTitle("Game data setup")
          .setMessage(e.toString())
          .setPositiveButton("Close", (d, w) -> finish())
          .show();
    }
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    requestedLanguage = null;
    applyLink(intent);
    if (chooseLanguageRequested()) showLanguageChoice();
    else if (applyRequested() && ready()) launchGame();
  }

  private boolean chooseLanguageRequested() {
    Uri data = getIntent().getData();
    return data != null
        && "teslreborn".equals(data.getScheme())
        && ("resources".equals(data.getHost()) || "language".equals(data.getHost()))
        && "1".equals(data.getQueryParameter("chooseLanguage"));
  }

  private void showLanguageChoice() {
    if (busy || language == null) return;
    new AlertDialog.Builder(this)
        .setTitle(tr("Game language at launch"))
        .setSingleChoiceItems(
            LABELS,
            language.getSelectedItemPosition(),
            (dialog, position) -> {
              requestedLanguage = null;
              language.setSelection(position);
              dialog.dismiss();
              // setSelection may dispatch its listener later. Read the spinner
              // in the posted action, then use precisely the Game data path.
              language.post(
                  () -> {
                    refresh();
                    if (ready()) launchGame();
                    else message(tr("Download the missing language pack, then launch the game."));
                  });
            })
        .setNegativeButton(tr("Cancel"), (dialog, which) -> finish())
        .setOnCancelListener(dialog -> finish())
        .show();
  }

  private boolean applyRequested() {
    Uri data = getIntent().getData();
    return data != null
        && "teslreborn".equals(data.getScheme())
        && ("resources".equals(data.getHost()) || "language".equals(data.getHost()))
        && "1".equals(data.getQueryParameter("apply"));
  }

  /** The game asks to be restarted, to apply a downloaded patch (restart=1). */
  private boolean restartRequested() {
    Uri data = getIntent().getData();
    return applyRequested() && data != null && "1".equals(data.getQueryParameter("restart"));
  }

  private void applyLink(Intent intent) {
    Uri data = intent.getData();
    if (data != null
        && "teslreborn".equals(data.getScheme())
        && ("resources".equals(data.getHost()) || "language".equals(data.getHost()))) {
      String url = data.getQueryParameter("url"), key = data.getQueryParameter("token");
      if (url != null && address != null) address.setText(url);
      if (key != null && token != null) {
        token.setText(key);
        if (connectionHint != null)
          connectionHint.setText(
              tr(
                  "QR code scanned. Choose your language, then tap Choose language packs and"
                      + " download."));
      }
      String code = data.getQueryParameter("language");
      if (code != null)
        for (int i = 0; i < CODES.length; i++)
          if (CODES[i].equals(code)) {
            requestedLanguage = code;
            if (language != null) language.setSelection(i);
          }
    }
  }

  private void buildUi() {
    actions.clear();
    // The game's look: dark page, gold titles and actions, sizes in dp, and a
    // centred column instead of controls spanning a wide landscape screen.
    LinearLayout box = UiStyle.page(this);
    UiStyle.heading(this, box, tr("Game data setup"));
    UiStyle.version(this, box, setup);
    UiStyle.body(
        this,
        box,
        tr(
            "Choose a game language. To download from your PC, start transfer in the builder and"
                + " scan its QR code. Wi-Fi and Tailscale need no certificate."));
    UiStyle.label(this, box, tr("Interface language"));
    uiLanguage = new Spinner(this);
    UiStyle.field(this, uiLanguage);
    uiLanguage.setAdapter(
        new ArrayAdapter<String>(
            this,
            android.R.layout.simple_spinner_dropdown_item,
            Arrays.copyOfRange(LABELS, 1, LABELS.length)));
    for (int i = 1; i < CODES.length; i++)
      if (CODES[i].equals(uiCode)) uiLanguage.setSelection(i - 1);
    box.addView(uiLanguage);
    uiLanguage.setOnItemSelectedListener(
        new AdapterView.OnItemSelectedListener() {
          public void onNothingSelected(AdapterView<?> p) {}

          public void onItemSelected(AdapterView<?> p, View v, int i, long id) {
            if (!CODES[i + 1].equals(uiCode)) {
              uiCode = CODES[i + 1];
              getPreferences(0).edit().putString("uiLanguage", uiCode).commit();
              if (!busy) {
                String previousAddress = address.getText().toString();
                String previousToken = token.getText().toString();
                buildUi();
                address.setText(previousAddress);
                token.setText(previousToken);
                refresh();
              }
            }
          }
        });
    UiStyle.label(this, box, tr("Game language at launch"));
    String savedGameSelection = selection();
    language = new Spinner(this);
    UiStyle.field(this, language);
    language.setAdapter(
        new ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item, LABELS));
    box.addView(language);
    String saved = savedGameSelection;
    for (int i = 0; i < CODES.length; i++) if (CODES[i].equals(saved)) language.setSelection(i);
    Button system = new Button(this);
    system.setText(tr("Use system language for the game"));
    system.setOnClickListener(v -> language.setSelection(0));
    UiStyle.button(this, system, false);
    box.addView(system);
    // On the main page, not under Advanced: the player looks for it here
    // (report 30), and it is the only way to move a phone between channels.
    try {
      addChannelChoice(box, UpdateConfig.ensure(root, setup.optString("hookFeed", "")));
    } catch (Exception error) {
      message(error.toString());
    }
    addFrameRateChoice(box);
    actions.add(system);
    LinearLayout advanced = new LinearLayout(this);
    advanced.setOrientation(1);
    advanced.setVisibility(View.GONE);
    address = new EditText(this);
    address.setSingleLine(true);
    address.setHint("http://192.168.1.10:12345/");
    address.setInputType(
        android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
    address.setText(getPreferences(0).getString("address", ""));
    UiStyle.field(this, address);
    advanced.addView(address);
    token = new EditText(this);
    token.setSingleLine(true);
    token.setHint(tr("Connection code shown on your PC"));
    token.setInputType(
        android.text.InputType.TYPE_CLASS_TEXT
            | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
    UiStyle.field(this, token);
    advanced.addView(token);
    button(
        box,
        "Scan QR code to download game data from your PC",
        () -> startActivityForResult(new Intent(this, ScanActivity.class), 10));
    connectionHint = new TextView(this);
    connectionHint.setTextColor(0xff81c995);
    box.addView(connectionHint);
    download = button(box, "Choose language packs and download", () -> download());
    cancelConnection = new Button(this);
    cancelConnection.setText(android.R.string.cancel);
    cancelConnection.setVisibility(View.GONE);
    cancelConnection.setOnClickListener(v -> cancelCatalog());
    UiStyle.button(this, cancelConnection, false);
    box.addView(cancelConnection);
    button(
        advanced,
        "Import OBB file",
        () -> {
          Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
          intent.setType("*/*");
          intent.addCategory(Intent.CATEGORY_OPENABLE);
          startActivityForResult(intent, 11);
        });
    button(
        box,
        "Import data ZIP",
        () -> {
          Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
          intent.setType("*/*");
          intent.addCategory(Intent.CATEGORY_OPENABLE);
          startActivityForResult(intent, 12);
        });
    embedded = button(advanced, "Install included language packs", () -> installEmbedded());
    remove =
        button(
            advanced,
            "Remove selected language",
            () -> {
              final String code = selected();
              new AlertDialog.Builder(this)
                  .setMessage("Remove installed language " + code + "?")
                  .setNegativeButton("Cancel", null)
                  .setPositiveButton("Remove", (d, w) -> runMutation(() -> installer.remove(code)))
                  .show();
            });
    button(
        box,
        "Advanced",
        () ->
            advanced.setVisibility(
                advanced.getVisibility() == View.GONE ? View.VISIBLE : View.GONE));
    button(box, "Share diagnostic report", () -> startActivity(new Intent(this, DiagnosticsActivity.class)));
    addDiagnosticsAndUpdates(advanced);
    box.addView(advanced);
    launch = button(box, "Launch game", () -> launchGame());
    UiStyle.button(this, launch, true);
    status = UiStyle.body(this, box, "");
    status.setTextIsSelectable(true);
    language.setOnItemSelectedListener(
        new android.widget.AdapterView.OnItemSelectedListener() {
          public void onNothingSelected(android.widget.AdapterView<?> parent) {}

          public void onItemSelected(
              android.widget.AdapterView<?> parent, View view, int position, long id) {
            if (initialized && !busy) requestedLanguage = null;
            if (initialized)
              getPreferences(0)
                  .edit()
                  .putString("language", CODES[position])
                  .putInt("setupVersion", 2)
                  .apply();
            refresh();
            if (initialized && !busy && !installer.installed(selected())) {
              JSONArray included = setup.optJSONArray("embeddedPacks");
              for (int i = 0; i < included.length(); i++) {
                JSONObject pack = included.optJSONObject(i);
                if (pack != null && selected().equals(pack.optString("id"))) {
                  installEmbedded();
                  break;
                }
              }
            }
          }
        });
  }

  /**
   * Stable (main of the main repository) or Test (its test branch). The phone
   * keeps the feed it was first given, so this is the only way to move it.
   * The repository moved from ssorgatem to Solomag (26.11.2026); GitHub still
   * serves the old addresses, so a feed or a setup from before the move names
   * the same channel (sameFeed).
   */
  static final String STABLE_FEED =
      "https://raw.githubusercontent.com/Solomag/tesl-reborn-android/main/updates/stable/manifest.json";
  static final String TEST_FEED =
      "https://raw.githubusercontent.com/Solomag/tesl-reborn-android/android-ui-and-update-loader/updates/test/manifest.json";

  static boolean sameFeed(String a, String b) {
    String old = "https://raw.githubusercontent.com/ssorgatem/tesl-reborn-android/";
    String now = "https://raw.githubusercontent.com/Solomag/tesl-reborn-android/";
    return a != null && b != null && a.replace(old, now).equals(b.replace(old, now));
  }

  private void addChannelChoice(LinearLayout box, JSONObject config) {
    // A setup from a Builder without hookChannels still offers both channels.
    JSONObject channels = setup.optJSONObject("hookChannels");
    String stable = channels != null && channels.has("stable") ? channels.optString("stable") : STABLE_FEED;
    String test = channels != null && channels.has("test") ? channels.optString("test") : TEST_FEED;
    String current = config.optString("feedUrl", "");
    UiStyle.label(this, box, tr("Update channel"));
    RadioGroup group = new RadioGroup(this);
    group.setOrientation(LinearLayout.HORIZONTAL);
    RadioButton stableChoice = new RadioButton(this), testChoice = new RadioButton(this);
    stableChoice.setText(tr("Stable"));
    testChoice.setText(tr("Test"));
    for (RadioButton choice : new RadioButton[] {stableChoice, testChoice}) {
      choice.setId(View.generateViewId());
      choice.setTextColor(UiStyle.TEXT);
      choice.setButtonTintList(android.content.res.ColorStateList.valueOf(UiStyle.GOLD));
      choice.setPadding(0, 0, UiStyle.dp(this, 24), 0);
      group.addView(choice);
    }
    if (sameFeed(current, stable)) stableChoice.setChecked(true);
    else if (sameFeed(current, test)) testChoice.setChecked(true);
    group.setOnCheckedChangeListener(
        (g, id) -> {
          try {
            UpdateConfig.put(root, "feedUrl", id == stableChoice.getId() ? stable : test);
          } catch (Exception error) {
            message(error.toString());
          }
        });
    box.addView(group);
    UiStyle.body(
        this,
        box,
        tr("The channel applies on the next game start. Test gets new patches first and may be less stable."));
  }

  /**
   * A labelled slider over the given values; the label shows the value.
   * The default value removes the key, so the game keeps its own setting.
   */
  private void addGraphicsSlider(LinearLayout box, File file, JSONObject graphics, String key, String title,
      int[] values, int standard, String unit, String hint) {
    TextView label = UiStyle.label(this, box, title);
    SeekBar bar = new SeekBar(this);
    bar.setMax(values.length - 1);
    int saved = graphics.optInt(key, standard), nearest = 0;
    for (int i = 0; i < values.length; i++)
      if (Math.abs(values[i] - saved) < Math.abs(values[nearest] - saved)) nearest = i;
    bar.setProgress(nearest);
    bar.setProgressTintList(android.content.res.ColorStateList.valueOf(UiStyle.GOLD));
    bar.setThumbTintList(android.content.res.ColorStateList.valueOf(UiStyle.GOLD));
    bar.setPadding(UiStyle.dp(this, 8), UiStyle.dp(this, 12), UiStyle.dp(this, 8), UiStyle.dp(this, 12));
    Runnable show = () -> {
      int value = values[bar.getProgress()];
      label.setText(title + ": " + value + unit + (value == standard ? " (" + tr("standard") + ")" : ""));
    };
    show.run();
    bar.setOnSeekBarChangeListener(
        new SeekBar.OnSeekBarChangeListener() {
          @Override
          public void onProgressChanged(SeekBar seekBar, int progress, boolean fromUser) {
            show.run();
          }

          @Override
          public void onStartTrackingTouch(SeekBar seekBar) {}

          @Override
          public void onStopTrackingTouch(SeekBar seekBar) {
            int value = values[seekBar.getProgress()];
            try {
              if (value == standard) graphics.remove(key);
              else graphics.put(key, value);
              PackInstaller.writeJson(file, graphics);
              graphicsChanged = true;
            } catch (Exception error) {
              message(error.toString());
            }
          }
        });
    box.addView(bar);
    UiStyle.body(this, box, hint);
  }

  private void addFrameRateChoice(LinearLayout box) {
    File file = new File(root, "tesl-reborn-graphics.json");
    JSONObject config;
    try {
      config = file.isFile() ? new JSONObject(new String(PackInstaller.read(new java.io.FileInputStream(file), 64 * 1024), "UTF-8")) : new JSONObject();
    } catch (Exception error) {
      config = new JSONObject();
    }
    final JSONObject graphics = config;
    // The rate is a ceiling: the hook never goes above it and steps down to
    // what the phone holds. Every 5 FPS from 30 up to the fastest refresh
    // rate, plus the rates that divide a refresh rate (those pace evenly;
    // report 44: 90 on a 120 Hz display ran unevenly).
    java.util.TreeSet<Integer> rates = new java.util.TreeSet<>();
    int fastest = 60;
    try {
      for (android.view.Display.Mode mode : getWindowManager().getDefaultDisplay().getSupportedModes()) {
        int hz = Math.round(mode.getRefreshRate());
        fastest = Math.max(fastest, hz);
        for (int rate = 20; rate <= hz; rate++) if (hz % rate == 0) rates.add(rate);
      }
    } catch (Exception ignored) {
    }
    for (int rate = 30; rate <= fastest; rate += 5) rates.add(rate);
    int[] rateValues = new int[rates.size()];
    int at = 0;
    for (int rate : rates) rateValues[at++] = rate;
    addGraphicsSlider(box, file, graphics, "frameRate", tr("Frame rate"), rateValues, 60, " FPS",
        tr("The highest frame rate; a phone that cannot hold it is lowered automatically. Applies on the next game start."));
    // Render resolution was removed: the battle is CPU-bound (report 90).
    // The hook's corner frame counter. Until it is set here the hook shows it
    // on the Test channel only.
    Switch counter = new Switch(this);
    counter.setText(tr("Show FPS counter"));
    counter.setTextColor(UiStyle.TEXT);
    boolean testChannel = false;
    try {
      testChannel =
          UpdateConfig.ensure(root, setup.optString("hookFeed", "")).optString("feedUrl", "").contains("/updates/test/");
    } catch (Exception ignored) {
    }
    counter.setChecked(graphics.optBoolean("showFps", testChannel));
    counter.setOnCheckedChangeListener(
        (button, shown) -> {
          try {
            graphics.put("showFps", shown);
            PackInstaller.writeJson(file, graphics);
              graphicsChanged = true;
          } catch (Exception error) {
            message(error.toString());
          }
        });
    box.addView(counter);
  }

  private void addDiagnosticsAndUpdates(LinearLayout box) {
    try {
      JSONObject config = UpdateConfig.ensure(root, setup.optString("hookFeed", ""));
      Switch updates = new Switch(this);
      updates.setText(tr("Automatic patch updates"));
      updates.setChecked(config.optBoolean("enabled", true));
      updates.setTextColor(UiStyle.TEXT);
      updates.setOnCheckedChangeListener(
          (button, enabled) -> {
            try {
              UpdateConfig.put(root, "enabled", enabled);
            } catch (Exception error) {
              message(error.toString());
            }
          });
      box.addView(updates);
      TextView updateInfo = new TextView(this);
      String info = tr("Updates apply on the next game start.");
      try {
        JSONObject state = PackInstaller.json(new File(root, "tesl-reborn-update-status.json"));
        JSONObject current = state.optJSONObject("current"),
            pending = state.optJSONObject("pending");
        if (current != null) info += "\n" + current.optString("version");
        String status = state.optString("status");
        if (pending != null) info += "\n" + tr("Update downloaded. Restart the game.");
        else if (status.equals("up-to-date")) info += "\n" + tr("Up to date");
        else if (status.equals("update-error"))
          info += "\n" + tr("Update check failed. Retry on the next game start.");
      } catch (Exception ignored) {
      }
      if (config.optBoolean("safeMode", false)) info += "\nSafe mode";
      updateInfo.setText(info);
      updateInfo.setTextColor(UiStyle.TEXT);
      box.addView(updateInfo);
      TextView source = new TextView(this);
      source.setText(config.optString("feedUrl", ""));
      source.setTextColor(UiStyle.MUTED);
      source.setTextIsSelectable(true);
      box.addView(source);
      Switch marker = new Switch(this);
      marker.setText(tr("Show Ctrl+D test area"));
      boolean visible = false;
      try {
        visible =
            PackInstaller.json(new File(root, "tesl-reborn-debug-marker.json"))
                .optBoolean("enabled", false);
      } catch (Exception ignored) {
      }
      marker.setChecked(visible);
      marker.setTextColor(UiStyle.TEXT);
      marker.setOnCheckedChangeListener(
          (button, enabled) -> {
            try {
              PackInstaller.writeJson(
                  new File(root, "tesl-reborn-debug-marker.json"),
                  new JSONObject().put("enabled", enabled));
            } catch (Exception error) {
              message(error.toString());
            }
          });
      box.addView(marker);
    } catch (Exception error) {
      message(error.toString());
    }
  }

  private Button button(LinearLayout box, String text, Runnable action) {
    Button b = new Button(this);
    actions.add(b);
    b.setText(tr(text));
    b.setOnClickListener(v -> action.run());
    UiStyle.button(this, b, false);
    box.addView(b);
    return b;
  }

  private String selection() {
    if (requestedLanguage != null && applyRequested()) return requestedLanguage;
    if (language != null) return CODES[language.getSelectedItemPosition()];
    if (requestedLanguage != null) return requestedLanguage;
    String value =
        getPreferences(0).getInt("setupVersion", 0) >= 2
            ? getPreferences(0).getString("language", setup.optString("defaultLanguage", "en_us"))
            : setup.optString("defaultLanguage", "en_us");
    return Arrays.asList(CODES).contains(value) ? value : "en_us";
  }

  private String selected() { return packCode(chosenLanguage()); }

  private String chosenLanguage() {
    String code = selection();
    return code.equals("system") ? systemLanguageCode() : code;
  }

  static String systemLanguageCode() {
    Locale locale =
        android.content.res.Resources.getSystem().getConfiguration().getLocales().get(0);
    String lang = locale.getLanguage();
    if (lang.equals("es")) return locale.getCountry().equals("MX") ? "es_mx" : "es_es";
    for (String c : CODES) if (c.startsWith(lang + "_")) return c;
    return "en_us";
  }

  private boolean obbReady() {
    return verifiedObb(obbFile, setup, getPreferences(0));
  }

  static boolean verifiedObb(File obbFile, JSONObject setup, SharedPreferences prefs) {
    try {
      if (obbFile == null || !obbFile.isFile()) return false;
      JSONObject expected = setup.optJSONObject("obb");
      if (expected != null && obbFile.length() != expected.getLong("bytes")) return false;
      boolean hashed = expected == null
          || prefs.getLong("obbSize", -1) == obbFile.length()
              && prefs.getLong("obbModified", -1) == obbFile.lastModified()
              && expected.getString("sha256").equals(prefs.getString("obbHash", ""));
      if (!hashed) return false;
      // Opening the multi-gigabyte OBB reads its whole directory; it runs on
      // every tap of the icon, on the main thread. Done once per file.
      if (prefs.getLong("obbZipSize", -1) == obbFile.length()
          && prefs.getLong("obbZipModified", -1) == obbFile.lastModified()) return true;
      try (ZipFile zip = new ZipFile(obbFile)) {
        if (zip.getEntry("assets/versions.json") == null) return false;
      }
      prefs.edit().putLong("obbZipSize", obbFile.length()).putLong("obbZipModified", obbFile.lastModified()).apply();
      return true;
    } catch (Exception e) {
      return false;
    }
  }

  @Override
  protected void onResume() {
    super.onResume();
    if (installer != null && setup != null && language != null) {
      refresh();
      if (!busy && obbFile != null && obbFile.isFile() && !obbReady())
        run(
            () -> {
              JSONObject expected = setup.optJSONObject("obb");
              if (expected != null) {
                message("Checking base game data…");
                if (obbFile.length() != expected.getLong("bytes")
                    || !PackInstaller.hash(obbFile).equals(expected.getString("sha256")))
                  throw new IOException(
                      "Base game data is incomplete or corrupt. Import it again or download it from"
                          + " your PC.");
                rememberObb(expected);
              }
            });
    }
  }

  private void stopGameProcess() throws Exception {
    GameProcess.stop(this);
  }

  private String tr(String value) {
    return UiStrings.text(uiCode, value);
  }

  private boolean ready() {
    return obbReady() && installer.installed("common") && installer.installed(selected());
  }

  private void refresh() {
    if (status == null) return;
    boolean ready = ready();
    for (Button action : actions) action.setEnabled(!busy);
    launch.setEnabled(!busy && ready);
    download.setEnabled(!busy);
    embedded.setEnabled(!busy && setup.optJSONArray("embeddedPacks").length() > 0);
    remove.setEnabled(!busy && installer.installed(selected()));
    language.setEnabled(!busy);
    uiLanguage.setEnabled(!busy);
    status.setText(
        tr("Game language at launch")
            + ": "
            + selected()
            + "\n"
            + tr("Base game data (OBB)")
            + ": "
            + tr(obbReady() ? "Installed" : "Missing")
            + "\n"
            + tr("Common resources")
            + ": "
            + tr(installer.installed("common") ? "Installed" : "Missing")
            + "\n"
            + tr("Language pack")
            + ": "
            + tr(installer.installed(selected()) ? "Installed" : "Missing")
            + "\n"
            + (ready()
                ? tr("Ready to launch")
                : tr(
                    "Install the missing items above. APK alone does not include the base game"
                        + " data.")));
  }

  private void message(String text) {
    runOnUiThread(
        () -> {
          if (status != null && !isDestroyed()) status.setText(tr(text));
        });
  }

  private interface Task {
    void run() throws Exception;
  }

  private void run(Task task) {
    if (busy) return;
    busy = true;
    refresh();
    worker.execute(
        () -> {
          String failure = null;
          try {
            task.run();
          } catch (Exception e) {
            DiagnosticsArchive.nativeError(getFilesDir(), e);
            failure = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
          }
          final String error = failure;
          runOnUiThread(
              () -> {
                if (isDestroyed()) return;
                busy = false;
                if (error != null && status == null) {
                  buildUi();
                  initialized = true;
                  applyLink(getIntent());
                }
                refresh();
                if (error != null)
                  new AlertDialog.Builder(this)
                      .setTitle(tr("Transfer incomplete"))
                      .setMessage(error)
                      .setPositiveButton("OK", null)
                      .show();
              });
        });
  }

  private void markMutation() throws Exception {
    stopGameProcess();
    dataChanged = true;
  }

  private void runMutation(Task task) {
    run(
        () -> {
          markMutation();
          task.run();
        });
  }

  private void installEmbedded() {
    final String code = selected();
    run(
        () -> {
          if (obbFile.isFile() && !obbReady()) verifyExistingObb();
          JSONArray packs = setup.getJSONArray("embeddedPacks");
          for (int i = 0; i < packs.length(); i++) {
            JSONObject pack = packs.getJSONObject(i);
            String id = pack.getString("id");
            if (installer.installed(id)
                && installer.installedHash(id).equals(pack.getString("sha256"))) continue;
            message("Installing " + id);
            File file = new File(getCacheDir(), pack.getString("sha256") + ".embedded");
            if (getCacheDir().getUsableSpace() < pack.getLong("bytes") + 32L * 1024 * 1024)
              throw new IOException("Not enough space to install the included pack");
            try {
              try (InputStream in = getAssets().open("tesl-reborn/" + pack.getString("path"));
                  FileOutputStream out = new FileOutputStream(file)) {
                byte[] b = new byte[1024 * 1024];
                int n;
                long size = 0;
                while ((n = in.read(b)) != -1) {
                  size += n;
                  if (size > pack.getLong("bytes"))
                    throw new IOException("Oversized embedded pack");
                  out.write(b, 0, n);
                }
                out.getFD().sync();
              }
              markMutation();
              installer.install(file, pack);
            } finally {
              file.delete();
            }
          }
        });
  }

  private void cancelCatalog() {
    catalogGeneration++;
    if (catalogTask != null) catalogTask.cancel(true);
    catalogTask = null;
    installer.cancelCatalog();
    busy = false;
    cancelConnection.setVisibility(View.GONE);
    refresh();
  }

  private void download() {
    if (busy) return;
    boolean all = true;
    // Chinese is the English pack plus a text overlay: check the pack it uses.
    for (String code : CODES) if (!code.equals("system") && !installer.installed(packCode(code))) { all = false; break; }
    if (all) {
      new AlertDialog.Builder(this).setTitle(tr("All language packs are installed"))
        .setMessage(tr("All available languages are already on this phone. Connect to your PC only to check for newer packs or reinstall them."))
        .setNegativeButton(android.R.string.cancel, null)
        .setPositiveButton(tr("Check PC anyway"), (d,w) -> downloadCatalog()).show();
      return;
    }
    downloadCatalog();
  }

  private void downloadCatalog() {
    if (busy) return;
    final String url = address.getText().toString().trim(), key = token.getText().toString().trim();
    getPreferences(0).edit().putString("address", url).apply();
    final int generation = ++catalogGeneration;
    busy = true; refresh(); cancelConnection.setVisibility(View.VISIBLE);
    message("Connecting to PC…");
    catalogTask = worker.submit(() -> {
      JSONObject received = null; String failure = null;
      try { received = installer.catalog(PackInstaller.baseUrl(url), key); }
      catch (Exception error) { failure = error.getMessage(); }
      final JSONObject catalog = received; final String error = failure;
      runOnUiThread(() -> {
        if (isDestroyed() || generation != catalogGeneration) return;
        catalogTask = null; busy = false;
        cancelConnection.setVisibility(View.GONE); refresh();
        if (catalog != null) chooseDownloads(url, key, catalog);
        else new AlertDialog.Builder(this).setTitle("PC unavailable")
          .setMessage("Start transfer on your PC and scan its new QR code.\n" + (error == null ? "Connection failed" : error))
          .setPositiveButton(android.R.string.ok, null).show();
      });
    });
  }

  private void chooseDownloads(String url, String key, JSONObject catalog) {
    if (isDestroyed()) return;
    try {
      List<String> ids = new ArrayList<>(), labels = new ArrayList<>();
      JSONArray packs = catalog.getJSONArray("packs");
      for (int i = 0; i < packs.length(); i++) {
        String id = packs.getJSONObject(i).getString("id");
        if (id.equals("common")) continue;
        ids.add(id);
        int index = Arrays.asList(CODES).indexOf(id);
        labels.add((index > 0 ? LABELS[index] : id) + (installer.installed(id) ? " ✓" : ""));
      }
      if (ids.isEmpty()) throw new IOException("No languages were prepared on the PC.");
      boolean[] checked = new boolean[ids.size()];
      Set<String> previous =
          getPreferences(0).getStringSet("downloadLanguages", Collections.emptySet());
      for (int i = 0; i < checked.length; i++)
        checked[i] = ids.get(i).equals(selected()) || previous.contains(ids.get(i));
      new AlertDialog.Builder(this)
          .setTitle("Choose languages to download")
          .setMultiChoiceItems(
              labels.toArray(new String[0]),
              checked,
              (d, which, enabled) -> checked[which] = enabled)
          .setNegativeButton("Cancel", null)
          .setNeutralButton(
              "Download all", (d, w) -> downloadPacks(url, key, catalog, new LinkedHashSet<>(ids)))
          .setPositiveButton(
              "Download selected",
              (d, w) -> {
                Set<String> selected = new LinkedHashSet<>();
                for (int i = 0; i < checked.length; i++) if (checked[i]) selected.add(ids.get(i));
                if (selected.isEmpty()) {
                  message("Select at least one language.");
                  return;
                }
                downloadPacks(url, key, catalog, selected);
              })
          .show();
    } catch (Exception e) {
      message(e.getMessage());
    }
  }

  private void downloadPacks(String url, String key, JSONObject catalog, Set<String> languages) {
    getPreferences(0).edit().putStringSet("downloadLanguages", new HashSet<>(languages)).apply();
    run(
        () -> {
          URL base = PackInstaller.baseUrl(url);
          if (!obbReady()) {
            JSONObject obb = catalog.optJSONObject("obb");
            if (obb == null)
              throw new IOException(
                  "This previous build cannot transfer OBB. Rebuild with Android 29 or import the"
                      + " OBB file.");
            JSONObject expected = setup.optJSONObject("obb");
            if (expected != null && !expected.getString("sha256").equals(obb.getString("sha256")))
              throw new IOException("Base game data does not match this APK");
            File file = installer.download(base, key, obb);
            installObb(new FileInputStream(file), obb);
            file.delete();
          }
          JSONArray packs = catalog.getJSONArray("packs");
          Map<String, JSONObject> byId = new HashMap<>();
          for (int i = 0; i < packs.length(); i++)
            byId.put(packs.getJSONObject(i).getString("id"), packs.getJSONObject(i));
          Set<String> wanted = new LinkedHashSet<>();
          wanted.add("common");
          wanted.addAll(languages);
          for (String id : wanted) {
            JSONObject pack = byId.get(id);
            if (installer.installed(id)
                && installer.installedHash(id).equals(pack.getString("sha256"))) continue;
            File file = installer.download(base, key, pack);
            markMutation();
            installer.install(file, pack);
            file.delete();
          }
          JSONObject installed = new JSONObject();
          if (!obbReady()) throw new IOException("Base game data is incomplete");
          for (String id : wanted) {
            installer.verifyInstalled(id);
            installed.put(id, installer.installedHash(id));
          }
          if (!key.isEmpty())
            try {
              String hash = catalog.has("obb") ? PackInstaller.hash(obbFile) : "";
              installer.complete(base, key, installed, hash);
            } catch (Exception e) {
              message(
                  "Resources installed; the PC did not receive confirmation. Transfer will stop"
                      + " after the idle timeout.");
            }
        });
  }

  private void launchGame() {
    if (!ready()) {
      refresh();
      return;
    }
    final String code = selected();
    final String overlay = overlayCode(chosenLanguage());
    final String chosen = selection();
    run(
        () -> {
          message("Checking installed resources…");
          installer.verifyInstalled("common");
          installer.verifyInstalled(code);
          String previousLanguage = "";
          try {
            JSONObject previous = PackInstaller.json(new File(root, "tesl-reborn-language.json"));
            previousLanguage = previous.optString("language") + "+" + previous.optString("overlay");
          } catch (Exception ignored) {}
          if (dataChanged || graphicsChanged || restartRequested() || !(code + "+" + overlay).equals(previousLanguage)) stopGameProcess();
          PackInstaller.writeJson(new File(root, "tesl-reborn-language.json"),
              new JSONObject().put("language", code).put("system", chosen.equals("system"))
                  .putOpt("overlay", overlay.isEmpty() ? null : overlay));
          getPreferences(0).edit().putBoolean("setupComplete", true).putInt("setupVersion", 2)
              .putString("language", chosen).commit();
          PackInstaller.writeJson(new File(root, "tesl-reborn-handoff.json"), new JSONObject()
              .put("androidBuild", 50).put("language", code).put("verified", true)
              .put("at", System.currentTimeMillis()));
          runOnUiThread(() -> startGame());
        });
  }

  private void startGame() {
    if (isDestroyed()) return;
    try {
      // A cold start goes through the update check, as from the icon (report
      // 151): a patch that cannot start leaves the game unpatched, and the
      // game then deletes the language pack, so every start would come from
      // here and never reach the feed. A running game is resumed as before.
      if (!GameProcess.running(this)) {
        Intent gate = new Intent(this, LaunchActivity.class);
        gate.putExtra(LaunchActivity.FROM_SETUP_EXTRA, true);
        // Hand on the game activity we already resolved, so the gate can start
        // the game even if its own setup.json read fails (no bounce-back loop).
        String game = setup != null ? setup.optString("gameActivity", null) : null;
        if (game != null) gate.putExtra(LaunchActivity.GAME_ACTIVITY_EXTRA, game);
        gate.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        startActivity(gate);
        overridePendingTransition(0, 0);
        finish();
        overridePendingTransition(0, 0);
        return;
      }
      Intent intent = new Intent(Intent.ACTION_MAIN);
      intent.addCategory(Intent.CATEGORY_LAUNCHER);
      intent.setClassName(getPackageName(), setup.getString("gameActivity"));
      intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
      intent.addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION);
      startActivity(intent);
      overridePendingTransition(0, 0);
      finish();
      overridePendingTransition(0, 0);
    } catch (Exception e) {
      new AlertDialog.Builder(this).setMessage(e.toString()).setPositiveButton("OK", null).show();
    }
  }

  private boolean readyFor(String code) {
    return obbReady() && installer.installed("common") && installer.installed(code);
  }

  private void verifyExistingObb() throws Exception {
    JSONObject expected = setup.optJSONObject("obb");
    if (expected == null) return;
    message("Checking base game data…");
    if (obbFile.length() != expected.getLong("bytes")
        || !PackInstaller.hash(obbFile).equals(expected.getString("sha256")))
      throw new IOException(
          "Base game data is incomplete or corrupt. Import or download it again.");
    rememberObb(expected);
  }

  private void rememberObb(JSONObject meta) throws Exception {
    getPreferences(0)
        .edit()
        .putLong("obbSize", obbFile.length())
        .putLong("obbModified", obbFile.lastModified())
        .putString("obbHash", meta.getString("sha256"))
        .commit();
  }

  private void installObb(InputStream source, JSONObject meta) throws Exception {
    File part = new File(getObbDir(), obbFile.getName() + ".part");
    try (InputStream in = source) {
      if (meta == null) throw new IOException("Missing OBB metadata; rebuild this APK");
      PackInstaller.mkdir(getObbDir());
      if (part.exists() && !part.delete()) throw new IOException("Cannot replace partial OBB");
      if (getObbDir().getUsableSpace() < meta.getLong("bytes") + 32L * 1024 * 1024)
        throw new IOException("Not enough space for base game data");
      try {
        try (FileOutputStream out = new FileOutputStream(part)) {
          byte[] b = new byte[1024 * 1024];
          int n;
          long size = 0;
          while ((n = in.read(b)) != -1) {
            size += n;
            if (size > meta.getLong("bytes")) throw new IOException("Oversized OBB");
            out.write(b, 0, n);
          }
          out.getFD().sync();
        }
        if (part.length() != meta.getLong("bytes")
            || !PackInstaller.hash(part).equals(meta.getString("sha256")))
          throw new IOException("Base game data is incomplete or corrupt");
        markMutation();
        PackInstaller.atomic(part, obbFile);
        rememberObb(meta);
      } finally {
        part.delete();
      }
    }
  }

  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (result != RESULT_OK || data == null) {
      refresh();
      return;
    }
    // Recreated while the scanner was in front, on a path that launches the
    // game without building this page: there is no field to fill in.
    if (request == 10 && (connectionHint == null || download == null)) return;
    if (request == 10) {
      Intent link = new Intent(Intent.ACTION_VIEW, data.getData());
      applyLink(link);
      connectionHint.setText(
          tr(
              "QR code scanned. Choose your language, then tap Choose language packs and"
                  + " download."));
      download.requestFocus();
      download.announceForAccessibility(connectionHint.getText());
    } else if (request == 12 && data.getData() != null) {
      final Uri uri = data.getData();
      run(
          () ->
              DataArchive.install(
                  openPicked(uri),
                  setup.optJSONObject("obb"),
                  new File(getCacheDir(), "tesl-import"),
                  installer,
                  (in, meta) -> installObb(in, meta),
                  this::message));
    } else if (request == 11 && data.getData() != null) {
      final Uri uri = data.getData();
      run(() -> installObb(openPicked(uri), setup.optJSONObject("obb")));
    }
  }

  /**
   * Samsung's Downloads entry hands out media links it may not read itself
   * when another app (Telegram) saved the file: say how to pick it instead.
   */
  private InputStream openPicked(Uri uri) throws IOException {
    try {
      InputStream in = getContentResolver().openInputStream(uri);
      if (in == null) throw new IOException("Cannot open " + uri);
      return in;
    } catch (SecurityException e) {
      throw new IOException(tr(PICKED_FILE_DENIED) + "\n\n" + e.getMessage());
    }
  }

  static final String PICKED_FILE_DENIED =
      "Android did not allow reading this file through Downloads. Copy it to another folder"
          + " (for example Documents) with a file manager, then choose it again through the"
          + " phone's internal storage, not Downloads.";

  @Override
  public void onBackPressed() {
    if (catalogTask != null) { cancelCatalog(); return; }
    if (busy) {
      message("Wait for the transfer to finish or close the app through Android settings.");
      return;
    }
    super.onBackPressed();
  }

  @Override
  public void onDestroy() {
    worker.shutdownNow();
    super.onDestroy();
  }
}
