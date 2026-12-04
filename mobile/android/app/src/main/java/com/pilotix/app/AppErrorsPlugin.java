package com.pilotix.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The app's own errors for Control room › Doctor (S-15e4): what goes wrong outside the site's window.
 * - « native »: a crash of the app or of one of its plugins (any thread), caught by watchCrashes before Android closes it;
 * - « start » / « offline »: the app's own pages' errors, handed by mobile/www/errors.js (keep).
 * Kept on the phone (at most 10, the same error once per 10 minutes) until a Pilotix page signed in to a shop has sent
 * them to the server (website: lib/appErrors › list, then clear up to the last one it sent). No personal data: an error's
 * kind and the app's own place (class, method, line), never an exception's words; the pages' errors carry their own
 * code's words (they show no customer data). A page hands at most 3 at a time, so it can't push a crash out of the 10.
 * The pieces are the same as @pilotix/shared › APP_PIECES.
 */
@CapacitorPlugin(name = "AppErrors")
public class AppErrorsPlugin extends Plugin {

    private static final String PREFS = "pilotix_app_errors";
    private static final String ITEMS = "items";
    private static final String NEXT = "next";
    private static final int MAX = 10;
    private static final long QUIET_MS = 10 * 60 * 1000L;
    private static final int MESSAGE_MAX = 300;
    /** At most this many handed by a page in one call (the start page has one or two; never enough to push out a crash). */
    private static final int PAGE_MAX = 3;

    /** Every crash of the app is kept first (written at once: the app is about to close), then Android does as before. */
    public static void watchCrashes(Context context) {
        final Context app = context.getApplicationContext();
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        if (before instanceof Watcher) return;
        Thread.setDefaultUncaughtExceptionHandler(new Watcher(app, before));
    }

    private static final class Watcher implements Thread.UncaughtExceptionHandler {
        private final Context app;
        private final Thread.UncaughtExceptionHandler before;

        Watcher(Context app, Thread.UncaughtExceptionHandler before) {
            this.app = app;
            this.before = before;
        }

        @Override
        public void uncaughtException(Thread t, Throwable e) {
            try {
                keep(app, "native", describe(e), true);
            } catch (Throwable ignored) {
                // never in the way of the crash itself
            }
            if (before != null) before.uncaughtException(t, e);
        }
    }

    /**
     * « IllegalStateException — AppUpdatePlugin.install:123 »: the deepest cause's kind and the app's own place, never its
     * words (an exception may quote what it read: a name, an address in a notification or a JSON text).
     */
    static String describe(Throwable e) {
        Throwable root = e;
        for (int i = 0; i < 10 && root.getCause() != null && root.getCause() != root; i++) root = root.getCause();
        String text = root.getClass().getSimpleName();
        StackTraceElement at = null;
        for (StackTraceElement s : root.getStackTrace()) {
            if (s.getClassName().startsWith("com.pilotix.")) {
                at = s;
                break;
            }
        }
        if (at == null && root.getStackTrace().length > 0) at = root.getStackTrace()[0];
        if (at != null) {
            String cls = at.getClassName();
            text += " — " + cls.substring(cls.lastIndexOf('.') + 1) + "." + at.getMethodName() + ":" + at.getLineNumber();
        }
        return text;
    }

    private static boolean knownPiece(String piece) {
        return "start".equals(piece) || "offline".equals(piece) || "native".equals(piece);
    }

    /** Keeps one error; now: written before returning (a crash), else in the background. */
    static synchronized void keep(Context context, String piece, String message, boolean now) {
        if (!knownPiece(piece) || message == null) return;
        String text = message.replaceAll("\\s+", " ").trim();
        if (text.isEmpty()) return;
        if (text.length() > MESSAGE_MAX) text = text.substring(0, MESSAGE_MAX);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONArray items = read(prefs);
        long at = System.currentTimeMillis();
        for (int i = 0; i < items.length(); i++) {
            JSONObject o = items.optJSONObject(i);
            if (o != null && piece.equals(o.optString("piece")) && text.equals(o.optString("message")) && at - o.optLong("at") < QUIET_MS) return;
        }
        long id = prefs.getLong(NEXT, 1);
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("piece", piece);
            o.put("message", text);
            o.put("at", at);
            items.put(o);
        } catch (JSONException ignored) {
            return;
        }
        JSONArray kept = new JSONArray();
        for (int i = Math.max(0, items.length() - MAX); i < items.length(); i++) kept.put(items.opt(i));
        SharedPreferences.Editor edit = prefs.edit().putString(ITEMS, kept.toString()).putLong(NEXT, id + 1);
        if (now) edit.commit();
        else edit.apply();
    }

    private static JSONArray read(SharedPreferences prefs) {
        try {
            return new JSONArray(prefs.getString(ITEMS, "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    /** From the app's own start page (mobile/www/errors.js): { items: [{ piece: start | offline, message }] }. */
    @PluginMethod
    public void keep(PluginCall call) {
        JSArray items = call.getArray("items");
        if (items != null) {
            for (int i = 0; i < Math.min(items.length(), PAGE_MAX); i++) {
                JSONObject o = items.optJSONObject(i);
                if (o == null) continue;
                String piece = o.optString("piece");
                // « native » is the Android code's own: a page can't make one up
                if ("start".equals(piece) || "offline".equals(piece)) keep(getContext(), piece, o.optString("message", null), false);
            }
        }
        call.resolve();
    }

    /** For the website (lib/appErrors): { build, upTo: the last kept id, items: [{ piece, message }] }. */
    @PluginMethod
    public void list(PluginCall call) {
        JSObject r = new JSObject();
        r.put("build", build());
        JSArray out = new JSArray();
        long upTo = 0;
        synchronized (AppErrorsPlugin.class) {
            JSONArray items = read(getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE));
            for (int i = 0; i < items.length(); i++) {
                JSONObject o = items.optJSONObject(i);
                if (o == null) continue;
                JSObject e = new JSObject();
                e.put("piece", o.optString("piece"));
                e.put("message", o.optString("message"));
                out.put(e);
                upTo = Math.max(upTo, o.optLong("id"));
            }
        }
        r.put("upTo", upTo);
        r.put("items", out);
        call.resolve(r);
    }

    /** The website sent them: forgets every error up to that id (one kept meanwhile stays for the next send). */
    @PluginMethod
    public void clear(PluginCall call) {
        Long upTo = call.getLong("upTo");
        if (upTo != null) {
            synchronized (AppErrorsPlugin.class) {
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                JSONArray items = read(prefs);
                JSONArray kept = new JSONArray();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject o = items.optJSONObject(i);
                    if (o != null && o.optLong("id") > upTo) kept.put(o);
                }
                prefs.edit().putString(ITEMS, kept.toString()).apply();
            }
        }
        call.resolve();
    }

    private long build() {
        try {
            PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? p.getLongVersionCode() : versionCode(p);
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo p) {
        return p.versionCode;
    }
}
