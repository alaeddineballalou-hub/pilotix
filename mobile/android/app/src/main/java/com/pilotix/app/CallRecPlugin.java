package com.pilotix.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.CallLog;
import android.provider.MediaStore;
import android.provider.Settings;
import android.telecom.TelecomManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.InputStream;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Call recording, step 1: the phone check (the owner, 11 Dec 2026; website lib/callRec.ts, Mon profil › Appels). Android
 * lets no app record a call: Pilotix can only read the file the phone's own recorder made. This check says whether it can.
 *  - facts: the phone's make, Android's version, its calling app, and what the person allowed (calls list, audio files);
 *  - ask: Android's two questions (the calls list, the audio files), then the same facts;
 *  - check: the facts, the last call answered a few seconds in the last day (its time, length and way — never its number)
 *    and the audio file added around it (its folder, kind, length, size, and whether Pilotix could open it — never its
 *    name, which often holds the number or the contact);
 *  - openSettings: the app's page in Android's settings (after a « Don't allow » that Android remembers).
 * Nothing is sent anywhere from here: the page decides (shared callrec.ts › phoneVerdict) and sends only the result.
 */
@CapacitorPlugin(
    name = "CallRec",
    permissions = {
        @Permission(strings = { Manifest.permission.READ_CALL_LOG }, alias = "calls"),
        // the audio files: Android 13+ asks for them alone, older phones for the whole storage
        @Permission(strings = { Manifest.permission.READ_MEDIA_AUDIO }, alias = "audio"),
        @Permission(strings = { Manifest.permission.READ_EXTERNAL_STORAGE }, alias = "storage")
    }
)
public class CallRecPlugin extends Plugin {

    /** A call shorter than this is not a test call (missed, or cut at once). */
    private static final int MIN_SECONDS = 5;
    /** How far back the test call may be. */
    private static final long DAY_MS = 24L * 3600_000L;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private String audioAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? "audio" : "storage";
    }

    /** granted · denied (Android remembers the « Don't allow »: only its settings can give it) · prompt (it may ask) */
    private String state(String alias) {
        PermissionState s = getPermissionState(alias);
        return s == PermissionState.GRANTED ? "granted" : s == PermissionState.DENIED ? "denied" : "prompt";
    }

    private boolean granted(String alias) {
        return getPermissionState(alias) == PermissionState.GRANTED;
    }

    private JSObject snapshot() {
        JSObject r = new JSObject();
        r.put("brand", Build.MANUFACTURER);
        r.put("model", Build.MODEL);
        r.put("android", Build.VERSION.RELEASE);
        r.put("sdk", Build.VERSION.SDK_INT);
        String dialer = defaultDialer();
        if (dialer != null) {
            r.put("dialer", dialer);
            String name = appName(dialer);
            if (name != null) r.put("dialerName", name);
        }
        r.put("calls", state("calls"));
        r.put("audio", state(audioAlias()));
        return r;
    }

    /** The phone's calling app (its package), or null. */
    private String defaultDialer() {
        try {
            TelecomManager tm = (TelecomManager) getContext().getSystemService(Context.TELECOM_SERVICE);
            return tm == null ? null : tm.getDefaultDialerPackage();
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** An app's name as the phone shows it (the manifest's <queries> lets Pilotix see the calling apps). */
    private String appName(String pkg) {
        try {
            PackageManager pm = getContext().getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(ai);
            return label == null ? null : label.toString();
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            return null;
        }
    }

    @PluginMethod
    public void facts(PluginCall call) {
        call.resolve(snapshot());
    }

    @PluginMethod
    public void ask(PluginCall call) {
        if (granted("calls") && granted(audioAlias())) {
            call.resolve(snapshot());
            return;
        }
        requestPermissionForAliases(new String[] { "calls", audioAlias() }, call, "afterAsk");
    }

    @PermissionCallback
    private void afterAsk(PluginCall call) {
        call.resolve(snapshot());
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void check(PluginCall call) {
        final JSObject r = snapshot();
        final boolean audio = granted(audioAlias());
        if (!granted("calls")) {
            call.resolve(r);
            return;
        }
        worker.execute(() -> {
            try {
                long[] last = lastCall();
                if (last != null) {
                    JSObject c = new JSObject();
                    c.put("at", last[0]);
                    c.put("seconds", last[1]);
                    c.put("out", last[2] == 1);
                    r.put("call", c);
                    if (audio) {
                        JSObject rec = recordingOf(last[0], last[1]);
                        if (rec != null) r.put("recording", rec);
                    }
                }
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "check failed" : e.getMessage());
            }
        });
    }

    /** The last call answered a few seconds in the last day: { its start (ms), its seconds, 1 if the phone made it } — its number is never read. */
    private long[] lastCall() {
        ContentResolver cr = getContext().getContentResolver();
        String[] cols = { CallLog.Calls.DATE, CallLog.Calls.DURATION, CallLog.Calls.TYPE };
        String where = CallLog.Calls.DURATION + " >= ? AND " + CallLog.Calls.DATE + " >= ? AND " + CallLog.Calls.TYPE + " IN (?, ?)";
        String[] args = {
            String.valueOf(MIN_SECONDS),
            String.valueOf(System.currentTimeMillis() - DAY_MS),
            String.valueOf(CallLog.Calls.INCOMING_TYPE),
            String.valueOf(CallLog.Calls.OUTGOING_TYPE)
        };
        try (Cursor c = cr.query(CallLog.Calls.CONTENT_URI, cols, where, args, CallLog.Calls.DATE + " DESC")) {
            if (c == null || !c.moveToFirst()) return null;
            return new long[] { c.getLong(0), c.getLong(1), c.getInt(2) == CallLog.Calls.OUTGOING_TYPE ? 1 : 0 };
        }
    }

    /**
     * The audio file the phone added around that call (from a minute before it to 10 minutes after its end): the one whose
     * length is the closest to the call's, a folder named like a recorder's first. A file far from the call's length in
     * another folder (a song, a voice note) is not it.
     */
    private JSObject recordingOf(long start, long seconds) {
        ContentResolver cr = getContext().getContentResolver();
        Uri uri = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        boolean relative = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        String pathCol = relative ? MediaStore.MediaColumns.RELATIVE_PATH : MediaStore.MediaColumns.DATA;
        String[] cols = {
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.Audio.AudioColumns.DURATION,
            MediaStore.MediaColumns.SIZE,
            pathCol,
            MediaStore.MediaColumns.DISPLAY_NAME
        };
        long from = start / 1000 - 60;
        long to = start / 1000 + seconds + 600;
        String where = MediaStore.MediaColumns.DATE_ADDED + " >= ? AND " + MediaStore.MediaColumns.DATE_ADDED + " <= ?";
        String[] args = { String.valueOf(from), String.valueOf(to) };
        long bestId = -1;
        long bestScore = Long.MAX_VALUE;
        String bestPath = null;
        String bestName = null;
        long bestMs = 0;
        long bestBytes = 0;
        try (Cursor c = cr.query(uri, cols, where, args, MediaStore.MediaColumns.DATE_ADDED + " DESC")) {
            if (c == null) return null;
            while (c.moveToNext()) {
                long ms = c.isNull(2) ? 0 : c.getLong(2);
                String path = c.isNull(4) ? "" : c.getString(4);
                boolean named = looksLikeCalls(path);
                long diff = ms > 0 ? Math.abs(ms / 1000 - seconds) : 600;
                if (!named && ms > 0 && diff > Math.max(15, seconds / 2)) continue;
                long score = diff - (named ? 1000 : 0);
                if (score < bestScore) {
                    bestScore = score;
                    bestId = c.getLong(0);
                    bestPath = path;
                    bestName = c.isNull(5) ? "" : c.getString(5);
                    bestMs = ms;
                    bestBytes = c.isNull(3) ? 0 : c.getLong(3);
                }
            }
        }
        if (bestId < 0) return null;
        JSObject r = new JSObject();
        String folder = folderOf(bestPath, relative);
        if (folder != null) r.put("folder", folder);
        String ext = extOf(bestName);
        if (ext != null) r.put("ext", ext);
        if (bestMs > 0) r.put("seconds", bestMs / 1000);
        r.put("bytes", bestBytes);
        r.put("readable", canOpen(ContentUris.withAppendedId(uri, bestId)));
        return r;
    }

    /** A recorder's folder: Recordings/Call (Samsung), MIUI/sound_recorder/call_rec (Xiaomi), Record/PhoneRecord… */
    private static boolean looksLikeCalls(String path) {
        String p = path == null ? "" : path.toLowerCase(Locale.ROOT);
        return p.contains("call") || p.contains("record") || p.contains("enregistr") || p.contains("phone");
    }

    /** The folder only (« Recordings/Call/ »), never the file's own name, never a number. */
    private static String folderOf(String path, boolean relative) {
        if (path == null || path.isEmpty()) return null;
        String p = path;
        if (!relative) {
            int slash = p.lastIndexOf('/');
            p = slash > 0 ? p.substring(0, slash + 1) : "";
            p = p.replaceFirst("^/storage/emulated/\\d+/", "").replaceFirst("^/sdcard/", "");
        }
        // a recorder's folder per contact (« Call/0550123456/ »): the number never leaves the phone
        p = p.replaceAll("\\d{6,}", "…");
        if (p.isEmpty()) return null;
        return p.length() > 120 ? p.substring(p.length() - 120) : p;
    }

    /** The file's kind (m4a, mp3, amr…) from its name; the name itself is dropped. */
    private static String extOf(String name) {
        if (name == null) return null;
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) return null;
        String e = name.substring(dot + 1).toLowerCase(Locale.ROOT);
        return e.matches("[a-z0-9]{1,8}") ? e : null;
    }

    /** Pilotix can open the file: its first bytes are read (nothing is kept). */
    private boolean canOpen(Uri uri) {
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) return false;
            byte[] b = new byte[4096];
            return in.read(b) > 0;
        } catch (Exception e) {
            return false;
        }
    }
}
