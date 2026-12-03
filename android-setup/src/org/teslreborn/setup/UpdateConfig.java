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
   * Feeds and patches only from this project (runtime/channel.json
   * allowedFeeds): the config sits in shared storage, which other apps can
   * write on Android 8-10.
   */
  static boolean allowed(String url) {
    return url != null && (url.startsWith(REPOSITORY) || url.startsWith(LEGACY_REPOSITORY))
        && !url.matches(".*(?:/\\.{1,2}(?:/|$)|%).*") && validFeed(url);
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
