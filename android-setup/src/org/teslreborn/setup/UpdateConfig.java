package org.teslreborn.setup;

import java.io.File;
import java.net.URI;
import org.json.JSONObject;

/** The launcher and installer must configure the same channel before Unity boots. */
public final class UpdateConfig {
  /** The repository's own address; the old owner's address is moved to it. */
  static final String REPOSITORY = "https://raw.githubusercontent.com/Solomag/tesl-reborn-android/";
  static final String LEGACY_REPOSITORY = "https://raw.githubusercontent.com/ssorgatem/tesl-reborn-android/";

  /**
   * Feeds and patches only from this project's address (the same list as
   * runtime/channel.json allowedFeeds, compared by tests/test_select_channel.py):
   * the config sits in shared storage, which other apps can write on
   * Android 8-10. Forks' commits are served under it too; the loader's
   * signature check is what keeps their code out.
   */
  static final String[] FEEDS = {
    REPOSITORY + "main/updates/",
    REPOSITORY + "android-ui-and-update-loader/updates/",
  };

  static boolean allowed(String url) {
    if (url == null || url.matches(".*(?:/\\.{1,2}(?:/|$)|%).*") || !validFeed(url)) return false;
    for (String feed : FEEDS) if (url.startsWith(feed)) return true;
    return false;
  }

  public static JSONObject ensure(File root, String defaultFeed) throws Exception {
    File file = new File(root, "tesl-reborn-updater.json");
    JSONObject config;
    try {
      config = PackInstaller.json(file);
    } catch (Exception missing) {
      config = new JSONObject();
    }
    String before = config.toString();
    if (!config.has("enabled")) config.put("enabled", true);
    if (!config.has("safeMode")) config.put("safeMode", false);
    if (!config.has("allowLocalUpdates")) config.put("allowLocalUpdates", false);
    // Preserve a chosen channel and disabled/safe-mode settings. Repair only a
    // missing/empty feed left by builds which had no default channel.
    if (config.optString("feedUrl", "").isEmpty() && validFeed(defaultFeed))
      config.put("feedUrl", defaultFeed);
    // Both channels moved with the repository (the stable one too, now that
    // this APK shows either address as the same channel); a feed outside the
    // project goes back to the built-in one.
    String feed = config.optString("feedUrl", "");
    if (feed.startsWith(LEGACY_REPOSITORY))
      config.put("feedUrl", feed = REPOSITORY + feed.substring(LEGACY_REPOSITORY.length()));
    if (!feed.isEmpty() && !allowed(feed))
      config.put("feedUrl", allowed(defaultFeed) ? defaultFeed : "");
    if (!file.exists() || !before.equals(config.toString())) PackInstaller.writeJson(file, config);
    return config;
  }

  /**
   * Changes one setting in the file as it is now: the channel choice and the
   * updates switch each held their own copy, and writing a whole stale copy
   * undid the other one (and what the patch wrote meanwhile).
   */
  public static void put(File root, String key, Object value) throws Exception {
    File file = new File(root, "tesl-reborn-updater.json");
    JSONObject config;
    try {
      config = PackInstaller.json(file);
    } catch (Exception missing) {
      config = new JSONObject();
    }
    config.put(key, value);
    PackInstaller.writeJson(file, config);
  }

  private static boolean validFeed(String value) {
    try {
      URI uri = new URI(value);
      return "https".equals(uri.getScheme())
          && uri.getHost() != null
          && uri.getUserInfo() == null
          && uri.getQuery() == null
          && uri.getFragment() == null;
    } catch (Exception invalid) {
      return false;
    }
  }
}
