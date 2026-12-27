package org.teslreborn.setup;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.graphics.Color;
import android.view.Gravity;
import android.widget.*;
import java.util.concurrent.*;
import android.content.Intent;
import android.os.Bundle;
import java.io.File;
import java.io.InputStream;
import org.json.JSONObject;

/** Checks an update before a cold Unity start; never opens the resource form for a ready game. */
public final class LaunchActivity extends Activity {
  /** A running game is asked about an update at most this often. */
  static final long RUNNING_CHECK_INTERVAL = 10 * 60 * 1000L;
  /** Set by the resource screen after it verified the data and started nothing. */
  static final String FROM_SETUP_EXTRA = "org.teslreborn.setup.FROM_SETUP";
  /**
   * The game activity the resource screen already resolved, passed on with
   * FROM_SETUP so a start never depends on re-reading setup.json here: if that
   * read failed only in this activity, the FROM_SETUP start would otherwise
   * bounce back to the resource screen, which relaunches this one for ever.
   */
  static final String GAME_ACTIVITY_EXTRA = "org.teslreborn.setup.GAME_ACTIVITY";
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private PrelaunchUpdater.Cancellation cancel = new PrelaunchUpdater.Cancellation();
  private Intent destination;
  private boolean launched;
  private File external;
  private TextView progress;
  private LinearLayout box;

  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    DiagnosticsActivity.installShortcut(this);
    Intent target = new Intent(this, ResourceActivity.class);
    // Seed from the resource screen's own value, so a FROM_SETUP start survives
    // a setup.json read that fails only here; setup.json overwrites it below
    // when it is readable.
    String gameActivity = getIntent().getStringExtra(GAME_ACTIVITY_EXTRA);
    try {
      JSONObject setup;
      try (InputStream in = getAssets().open("tesl-reborn/setup.json")) {
        setup = new JSONObject(new String(PackInstaller.read(in, 256 * 1024), "UTF-8"));
      }
      gameActivity = setup.optString("gameActivity", gameActivity);
      File root = getExternalFilesDir(null);
      external = root;
      if (root == null) throw new java.io.IOException("App storage is unavailable");
      PackInstaller.writeJson(
          new File(root, "tesl-reborn-setup.json"),
          new JSONObject().put("api", 1).put("debugInput", "android-key-events")
              .put("androidBuild", setup.optInt("androidBuild", 50)).put("apkLevel", ApkLevel.LEVEL).put("languageTransition", true)
              .putOpt("builder", setup.optJSONObject("builder")));
      UpdateConfig.ensure(root, setup.optString("hookFeed", ""));
      JSONObject choice = PackInstaller.json(new File(root, "tesl-reborn-language.json"));
      String language = choice.getString("language");
      String system = ResourceActivity.systemLanguageCode();
      if (choice.optBoolean("system", false)
          && !(language.equals(ResourceActivity.packCode(system))
              && choice.optString("overlay").equals(ResourceActivity.overlayCode(system))))
        throw new java.io.IOException("System game language changed");
      PackInstaller installer =
          new PackInstaller(root, new File(getFilesDir(), "tesl-resource-downloads"), s -> {});
      File obb = new File(getObbDir(), "main.11009." + getPackageName() + ".obb");
      if (ResourceActivity.verifiedObb(
              obb, setup, getSharedPreferences(ResourceActivity.class.getName(), 0))
          && installer.installed("common")
          && installer.installed(language)) {
        target = new Intent(Intent.ACTION_MAIN);
        target.setClassName(getPackageName(), setup.getString("gameActivity"));
        target.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        destination = target;
        // The game was left while still loading and cannot finish it after
        // coming back (GestureBridge): start it again from scratch.
        if (getIntent().getBooleanExtra(GestureBridge.RESTART_EXTRA, false)) {
          restart(root, setup, "Restarting the game…"); return;
        }
        if (!GameProcess.running(this)) { checkUpdate(root,setup); return; }
        // A game kept in memory never reaches the cold-start check: ask the
        // feed, and offer a restart instead of silently resuming an old core.
        if (recentlyChecked()) { startGame("running"); return; }
        offerRestart(root,setup); return;
      }
    } catch (Exception ignored) {
      /* Missing/unverified data opens the installer. */
    }
    // The resource screen has just verified the data itself: never send the
    // player back to it from here, start the game as it did before.
    if (getIntent().getBooleanExtra(FROM_SETUP_EXTRA, false)) {
      if (gameActivity == null) {
        // Came from the resource screen but the game activity cannot be
        // resolved (setup.json unreadable here and none was passed on):
        // relaunching the resource screen would only bounce straight back
        // here, an endless loop. Stop on a message the player can act on.
        screen("The game could not be started. Please reopen TESL Reborn.");
        return;
      }
      target = new Intent(Intent.ACTION_MAIN);
      target.setClassName(getPackageName(), gameActivity);
      target.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
    }
    destination = target;
    startGame("skipped");
  }

  private boolean recentlyChecked() {
    try {
      long at = PackInstaller.json(new File(external,"tesl-reborn-prelaunch-status.json")).getLong("checkedAt");
      long age = System.currentTimeMillis() - at;
      return age >= 0 && age < RUNNING_CHECK_INTERVAL;
    } catch (Exception none) { return false; }
  }

  private void record(String status) {
    if(external == null)return;
    File file = new File(external,"tesl-reborn-prelaunch-status.json");
    // "skipped" and "running" asked no feed: they keep the time of the last
    // real check, or tapping the icon every few minutes would postpone the
    // next check (here and in the game) for ever.
    long checkedAt = System.currentTimeMillis();
    if (status.equals("skipped") || status.equals("running")) {
      try { checkedAt = PackInstaller.json(file).optLong("checkedAt", 0); } catch (Exception none) { checkedAt = 0; }
    }
    try {PackInstaller.writeJson(file, new JSONObject().put("status",status).put("checkedAt",checkedAt));}catch(Exception ignored){}
  }

  private void screen(String message) {
    box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);box.setGravity(Gravity.CENTER);
    box.setBackgroundColor(Color.BLACK);box.setPadding(24,24,24,24);
    TextView title=new TextView(this);title.setText("TESL Reborn");title.setTextColor(0xffffe8ad);title.setTextSize(26);
    box.addView(title);progress=new TextView(this);progress.setTextColor(Color.WHITE);progress.setTextSize(18);
    progress.setGravity(Gravity.CENTER);progress.setText(tr(message));box.addView(progress);
    setContentView(box);
  }

  private Button button(String label, Runnable action) {
    Button value=new Button(this);value.setText(tr(label));value.setOnClickListener(v->action.run());box.addView(value);
    return value;
  }

  private void checkUpdate(File root, JSONObject setup) {
    screen("Checking Reborn update…");
    button("Play now",()->startGame("skipped"));
    handler.postDelayed(()->startGame("timeout"),12000);
    stage(root,setup);
  }

  private void stage(File root, JSONObject setup) {
    worker.execute(()->{
      String result;
      try {
        JSONObject config=UpdateConfig.ensure(root,setup.optString("hookFeed",""));
        result=PrelaunchUpdater.check(getFilesDir(),config,setup.getJSONObject("hookRelease"),
          new PrelaunchUpdater.Https(),cancel,phase->runOnUiThread(()->{if(!launched)progress.setText(tr(phase));}),
          ()->!GameProcess.running(this));
      }catch(Exception error){result="unavailable";DiagnosticsArchive.nativeError(getFilesDir(),error);}
      final String status=result;
      runOnUiThread(()->{if(!launched)startGame(status);});
    });
  }

  /**
   * The game is running: only the manifest is read while Unity is alive. A
   * newer revision restarts the game with it at once - matches live on the
   * server and the restarted game rejoins one in progress (api/match/rejoin),
   * and the restart takes seconds, so there is nothing to ask.
   */
  private void offerRestart(File root, JSONObject setup) {
    screen("Checking Reborn update…");
    button("Back to the game",()->startGame("running"));
    handler.postDelayed(()->startGame("running-timeout"),8000);
    worker.execute(()->{
      PrelaunchUpdater.Offer offer;
      try {
        JSONObject config=UpdateConfig.ensure(root,setup.optString("hookFeed",""));
        offer=PrelaunchUpdater.offer(getFilesDir(),config,setup.getJSONObject("hookRelease"),new PrelaunchUpdater.Https(),cancel);
      }catch(Exception error){DiagnosticsArchive.nativeError(getFilesDir(),error);runOnUiThread(()->{if(!launched)startGame("running-unavailable");});return;}
      final PrelaunchUpdater.Offer found=offer;
      runOnUiThread(()->{
        if(launched)return;
        if(!found.newer()){startGame("running-"+found.status);return;}
        handler.removeCallbacksAndMessages(null);
        restart(root,setup,String.format(tr("Updating Reborn to %d…"),found.manifest.optLong("revision")));
      });
    });
  }

  private void restart(File root, JSONObject setup, String message) {
    screen(message);
    // The download gets a fresh deadline of its own.
    cancel=new PrelaunchUpdater.Cancellation();
    handler.postDelayed(()->startGame("timeout"),20000);
    worker.execute(()->{
      try {GameProcess.stop(this);}
      catch(Exception error){
        DiagnosticsArchive.nativeError(getFilesDir(),error);
        runOnUiThread(()->{if(!launched)startGame("restart-failed");});
        return;
      }
      runOnUiThread(()->{if(!launched)progress.setText(tr("Checking Reborn update…"));});
      stage(root,setup);
    });
  }

  // Keep the prelaunch update screen in English regardless of device/game locale.
  private String tr(String key) {return key;}

  private void startGame(String status) {
    if(launched || isDestroyed())return;
    cancel.cancel();launched=true;handler.removeCallbacksAndMessages(null);record(status);
    // This gate lives in its own task (taskAffinity in the builder manifest),
    // so the game, new or resumed, is started into the game's task.
    destination.addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION | Intent.FLAG_ACTIVITY_NEW_TASK);
    startActivity(destination);finish();
  }
  @Override public void onBackPressed(){startGame("skipped");}
  @Override public void onDestroy(){cancel.cancel();handler.removeCallbacksAndMessages(null);worker.shutdownNow();super.onDestroy();}
}
