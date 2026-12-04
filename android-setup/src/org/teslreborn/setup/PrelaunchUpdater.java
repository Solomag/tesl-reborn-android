package org.teslreborn.setup;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.security.MessageDigest;
import java.util.*;
import org.json.*;

/** Stages an API-1 pending core before Unity exists; the loader still owns trial/rollback. */
public final class PrelaunchUpdater {
  static final int LIMIT = 4 * 1024 * 1024;
  public interface Progress { void show(String phase); }
  public interface Transport { byte[] get(String url, int limit, Cancellation cancel) throws Exception; }
  public static final class Cancellation {
    private volatile boolean cancelled;
    private volatile HttpURLConnection connection;
    private final long deadline = System.nanoTime() + 12_000_000_000L;
    public synchronized void cancel() {
      cancelled = true;
      final HttpURLConnection c = connection;
      if (c != null) new Thread(() -> c.disconnect()).start();
    }
    public void check() throws IOException {
      if (cancelled || Thread.currentThread().isInterrupted() || System.nanoTime() > deadline)
        throw new IOException("Update check cancelled or timed out");
    }
  }
  /**
   * jsDelivr copies of a file on raw.githubusercontent.com (GitHub is cut off in mainland China);
   * empty for any other URL. The payload is still checked against the manifest's sha256.
   */
  static List<String> mirrors(String value) {
    java.util.regex.Matcher m = java.util.regex.Pattern
      .compile("https://raw\\.githubusercontent\\.com/([\\w.-]+)/([\\w.-]+)/([\\w.-]+)/([\\w./-]+)").matcher(value == null ? "" : value);
    List<String> out = new ArrayList<>();
    if (!m.matches() || Arrays.asList(m.group(4).split("/")).contains("..")) return out;
    for (String host : new String[]{"cdn.jsdelivr.net", "fastly.jsdelivr.net", "gcore.jsdelivr.net"})
      out.add("https://" + host + "/gh/" + m.group(1) + "/" + m.group(2) + "@" + m.group(3) + "/" + m.group(4));
    return out;
  }
  public static final class Https implements Transport {
    /** After one GitHub failure the mirrors go first: a blocked request can take long to fail. */
    private static volatile boolean mirrorFirst;
    public byte[] get(String value, int limit, Cancellation cancel) throws Exception {
      origin(value);
      List<String> mirrors = mirrors(value), order = new ArrayList<>();
      if (mirrorFirst) order.addAll(mirrors);
      order.add(value);
      if (!mirrorFirst) order.addAll(mirrors);
      Exception failure = null;
      for (String url : order) {
        try { return fetch(url, limit, cancel); }
        catch (Exception e) {
          cancel.check();
          if (url.equals(value)) { failure = e; if (!mirrors.isEmpty()) mirrorFirst = true; }
          else if (failure == null) failure = e;
        }
      }
      throw failure;
    }
    private static byte[] fetch(String value, int limit, Cancellation cancel) throws Exception {
      origin(value); cancel.check();
      HttpURLConnection c = (HttpURLConnection) new URL(value).openConnection();
      cancel.connection = c;
      c.setInstanceFollowRedirects(false); c.setConnectTimeout(4000); c.setReadTimeout(3000);
      c.setUseCaches(false); c.setRequestProperty("Accept-Encoding", "identity");
      c.setRequestProperty("Cache-Control", "no-cache");
      try {
        cancel.check();
        if (c.getResponseCode() != 200) throw new IOException("Update HTTP " + c.getResponseCode());
        if (c.getContentLengthLong() > limit) throw new IOException("Update exceeds size limit");
        try(InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
          byte[] b = new byte[16384]; int n;
          while ((n = in.read(b)) != -1) {
            cancel.check();
            if (out.size() + n > limit) throw new IOException("Update exceeds size limit");
            out.write(b, 0, n);
          }
          cancel.check(); return out.toByteArray();
        }
      } finally { cancel.connection = null; c.disconnect(); }
    }
  }
  static String origin(String value) throws Exception {
    if (value == null || value.length() > 2048 || !value.matches("https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:/[^\\s?#\\\\]*)?"))
      throw new IOException("Invalid HTTPS update URL");
    URI u = new URI(value);
    if (u.getHost() == null || u.getUserInfo() != null || u.getRawQuery() != null || u.getRawFragment() != null)
      throw new IOException("Invalid HTTPS update URL");
    return "https://" + u.getHost().toLowerCase(Locale.ROOT) + ":" + (u.getPort() == -1 ? 443 : u.getPort());
  }
  static long integer(JSONObject o, String key) throws Exception {
    Object value = o.get(key);
    if (!(value instanceof Number)) throw new IOException("Invalid numeric manifest field");
    double d = ((Number)value).doubleValue(); long n = ((Number)value).longValue();
    if (!Double.isFinite(d) || d != n || n < 0 || n > 9007199254740991L)
      throw new IOException("Invalid numeric manifest field");
    return n;
  }
  public static JSONObject validate(JSONObject m) throws Exception {
    for(String key:new String[]{"format","abi","version","sha256"})
      if(!(m.get(key) instanceof String))throw new IOException("Invalid string manifest field");
    if (integer(m,"schema") != 1 || !"tesl-reborn-hook-v1".equals(m.getString("format"))
        || integer(m,"loaderApi") != 1 || integer(m,"gameVersionCode") != 11009
        || !"arm64-v8a".equals(m.getString("abi")) || integer(m,"revision") < 1
        || integer(m,"bytes") < 1 || integer(m,"bytes") > LIMIT
        || !m.getString("version").matches("[a-zA-Z0-9._+\\-]{1,80}")
        || !m.getString("sha256").matches("[a-f0-9]{64}")) throw new IOException("Incompatible update manifest");
    JSONObject clean = new JSONObject();
    for (String k : new String[]{"schema","format","loaderApi","gameVersionCode","abi","revision","version","bytes","sha256"}) clean.put(k,m.get(k));
    // The ed25519 signature is checked by the loader (update-engine.js) before
    // a staged patch runs; here only its form, so it travels with the patch.
    Object signature = m.opt("signature");
    if (signature != null && signature != JSONObject.NULL) {
      if (!(signature instanceof String) || !((String) signature).matches("[a-f0-9]{128}"))
        throw new IOException("Invalid manifest signature");
      clean.put("signature", signature);
    }
    return clean;
  }
  static JSONObject read(File file, int limit) throws Exception {
    try(InputStream in = new FileInputStream(file)) {return new JSONObject(text(PackInstaller.read(in,limit)));}
  }
  static String text(byte[] bytes) throws Exception {
    return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
      .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
  }
  /** A local inbox test (the loader keeps signedFor) does not hold back releases. */
  static long revision(JSONObject value) {
    if (value != null && value.has("signedFor")) return 0;
    try {return integer(validate(value),"revision");} catch(Exception bad) {return 0;}
  }
  private static JSONObject state(File root) {
    try {JSONObject s=read(new File(root,"state.json"),32768);
      if (integer(s,"schema")==1 && s.optJSONArray("rejected")!=null) return s;
    }catch(Exception ignored){}
    try {return new JSONObject().put("schema",1).put("active",JSONObject.NULL).put("previous",JSONObject.NULL)
      .put("pending",JSONObject.NULL).put("booting",JSONObject.NULL).put("rejected",new JSONArray());}
    catch(Exception impossible) {throw new IllegalStateException(impossible);}
  }
  public static String check(File privateFiles, JSONObject config, JSONObject embedded,
      Transport transport, Cancellation cancel, Progress progress) throws Exception {
    return check(privateFiles,config,embedded,transport,cancel,progress,()->true);
  }
  /** What the feed offers against the saved state; nothing is downloaded or written. */
  public static final class Offer {
    public final String status; public final JSONObject manifest; final String url;
    Offer(String status, JSONObject manifest, String url) {this.status=status;this.manifest=manifest;this.url=url;}
    /** True when a newer core can be staged once Unity is not running. */
    public boolean newer() {return "newer".equals(status);}
  }
  /** Reads only the manifest: used while the game runs, where staging is not allowed. */
  public static Offer offer(File privateFiles, JSONObject config, JSONObject embedded,
      Transport transport, Cancellation cancel) throws Exception {
    if (!config.optBoolean("enabled",true) || config.optBoolean("safeMode",false)) return new Offer("disabled",null,null);
    String feed=config.optString("feedUrl",""); if(feed.isEmpty())return new Offer("no-feed",null,null);
    String host=origin(feed);
    if(!UpdateConfig.allowed(feed))return new Offer("feed-not-allowed",null,null);
    JSONObject base=validate(embedded);
    JSONObject state=state(new File(privateFiles,"tesl-reborn-updater"));
    if(!state.isNull("booting"))return new Offer("recovery-first",null,null); // Let API 1 reject the previous failed trial first.
    JSONObject remote=readManifest(transport.get(feed,32768,cancel));
    JSONObject clean=validate(remote);
    long floor=Math.max(integer(base,"revision"),Math.max(revision(state.optJSONObject("active")),revision(state.optJSONObject("pending"))));
    // While an inbox test runs, the release it replaced still counts (as in update-engine.js floor()).
    JSONObject active=state.optJSONObject("active");
    if(active!=null&&active.has("signedFor"))floor=Math.max(floor,revision(state.optJSONObject("previous")));
    if(integer(clean,"revision")<=floor)return new Offer("up-to-date",clean,null);
    JSONArray rejected=state.getJSONArray("rejected");String hash=clean.getString("sha256");
    for(int i=0;i<rejected.length();i++)if(hash.equals(rejected.optString(i)))return new Offer("rejected",clean,null);
    // A file that worked before but failed under this revision (update-engine.js failed()).
    JSONArray failed=state.optJSONArray("failedReleases");String entry=hash+":"+integer(clean,"revision");
    if(failed!=null)for(int i=0;i<failed.length();i++)if(entry.equals(failed.optString(i)))return new Offer("rejected",clean,null);
    // A local inbox test is never a release; the loader would drop it.
    if(!clean.has("signature")||remote.has("signedFor"))return new Offer("unsigned",clean,null);
    // The loader found this exact signature wrong (it checks; this side
    // cannot): fetching it again would only stop the game for nothing.
    JSONArray bad=state.optJSONArray("badSignatures");String key=hash+":"+clean.getString("signature");
    if(bad!=null)for(int i=0;i<bad.length();i++)if(key.equals(bad.optString(i)))return new Offer("bad-signature",clean,null);
    String url=remote.getString("url");if(!host.equals(origin(url))||!UpdateConfig.allowed(url))throw new IOException("Update payload is outside the update channel");
    return new Offer("newer",clean,url);
  }
  public static String check(File privateFiles, JSONObject config, JSONObject embedded,
      Transport transport, Cancellation cancel, Progress progress, java.util.function.BooleanSupplier mayStage) throws Exception {
    if (!config.optBoolean("enabled",true) || config.optBoolean("safeMode",false)) return "disabled";
    if (config.optString("feedUrl","").isEmpty()) return "no-feed";
    File root=new File(privateFiles,"tesl-reborn-updater"); PackInstaller.mkdir(root);
    progress.show("Checking Reborn update…");
    Offer offer=offer(privateFiles,config,embedded,transport,cancel);
    if(!offer.newer())return offer.status;
    JSONObject clean=offer.manifest,state=state(root);String hash=clean.getString("sha256"),url=offer.url;
    progress.show("Downloading Reborn update…");
    byte[] code=transport.get(url,LIMIT,cancel);cancel.check();
    progress.show("Verifying Reborn update…");
    if(code.length!=integer(clean,"bytes") || !hash.equals(PackInstaller.hex(MessageDigest.getInstance("SHA-256").digest(code)))
        || !text(code).startsWith("// TESL-REBORN-ANDROID-CORE v1\n")) throw new IOException("Update checksum, size or format differs");
    File pending=new File(root,hash+".js."+UUID.randomUUID()+".part");
    try {
      try(FileOutputStream out=new FileOutputStream(pending)){out.write(code);out.getFD().sync();}
      synchronized(cancel) {
        cancel.check();
        if(!mayStage.getAsBoolean())return "game-already-running";
        PackInstaller.atomic(pending,new File(root,hash+".js"));
        state.put("pending",clean);PackInstaller.writeJson(new File(root,"state.json"),state);
      }
    }finally{pending.delete();}
    return "staged";
  }
  private static JSONObject readManifest(byte[] value) throws Exception {
    if(value.length>32768)throw new IOException("Update manifest exceeds size limit");
    return new JSONObject(text(value));
  }
}
