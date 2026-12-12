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
import android.os.PowerManager;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.app.KeyguardManager;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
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
 *
 * Step 2, the recordings (the owner, 11 Dec 2026; website lib/callSync.ts):
 *  - count: how many calls were answered a few seconds since a time (no number, no name);
 *  - pending: the calls since a time with the numbers the page gives (the agent's own clients, from Pilotix): their
 *    number (written like Pilotix writes it), time, length, way, and the recording made of each (its id, size, kind and
 *    length — never its name or folder). A call with any other number never leaves this class;
 *  - read: a piece of one of those recordings (base64), only one that pending gave.
 *
 * The Pilotix robot (12 Dec 2026, CallRobot): on a phone whose calling app is Google's « Téléphone », the robot takes a
 * client call's recording from that app (« Partager » → Pilotix) into Pilotix's own space:
 *  - robot: right after a client call (the newest of the calls list, with the number the page gives), its recording;
 *  - check (robot: true): the phone check's test call, through the robot (its file is measured, then dropped);
 *  - openRobotSettings: Android's accessibility settings, where the agent turns the robot on;
 *  - forget: a robot's file, once Pilotix has it (pending lists them with negative ids; read opens them).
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
    /** The recordings `pending` gave: the only ones `read` opens. */
    private final Set<Long> readable = ConcurrentHashMap.newKeySet();
    /** The client calls `pending` gives, at most; the calls and the audio files it shares out; the biggest piece `read` gives. */
    private static final int MAX_CALLS = 300;
    private static final int MAX_ALL_CALLS = 3000;
    private static final int MAX_FILES = 3000;
    /** The calls just before the time asked share the files out too (their files never go to a later call). */
    private static final long SHARE_BEFORE_MS = 15L * 60_000L;
    private static final int MAX_READ = 2_000_000;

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
        // the robot (CallRobot): turned on in Android's settings and running · its test passed on this phone
        r.put("robot", CallRobot.ready(getContext()));
        r.put("robotTested", CallRobot.tested(getContext()));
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

    /** Android's accessibility settings: « Pilotix — envoi des appels » to turn on (the robot). */
    @PluginMethod
    public void openRobotSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void check(PluginCall call) {
        final JSObject r = snapshot();
        final boolean audio = granted(audioAlias());
        // a Google « Téléphone » phone with the robot on: the test call's recording through the robot
        final boolean robot = Boolean.TRUE.equals(call.getBoolean("robot", false)) && CallRobot.DIALER.equals(defaultDialer()) && CallRobot.ready(getContext());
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
                if (last == null || !robot || r.has("recording")) {
                    call.resolve(r);
                    return;
                }
                String busy = robotBusy();
                if (busy != null) {
                    r.put("robotFail", fail("start", busy));
                    call.resolve(r);
                    return;
                }
                // the test call's number: only to find its row on Google's screen (never sent, never kept)
                String digits = numberOf(last[0]);
                if (digits == null) {
                    r.put("robotFail", fail("list", "no-number"));
                    call.resolve(r);
                    return;
                }
                CallRobot.Job job = new CallRobot.Job(last[0], last[1], digits, true, res -> {
                    // a file of unknown length can't be told from another call's: not a pass
                    if (res.ok && res.file != null && res.seconds <= 0) {
                        res.file.delete();
                        res.ok = false;
                        res.step = "receive";
                        res.reason = "no-length";
                    }
                    if (res.ok && res.file != null) {
                        JSObject rec = new JSObject();
                        rec.put("folder", "Pilotix robot");
                        if (res.ext != null) rec.put("ext", res.ext);
                        if (res.seconds > 0) rec.put("seconds", res.seconds);
                        rec.put("bytes", res.bytes);
                        rec.put("readable", true);
                        r.put("recording", rec);
                        // the test call (a colleague): measured, never kept
                        res.file.delete();
                        CallRobot.setTested(getContext(), true);
                        r.put("robotTested", true);
                    } else {
                        r.put("robotFail", fail(res.step, res.reason));
                        if (res.dump != null) r.put("robotDump", res.dump);
                    }
                    call.resolve(r);
                });
                CallRobotService hands = CallRobotService.instance;
                if (hands == null || !CallRobot.begin(job)) {
                    r.put("robotFail", fail("start", hands == null ? "off" : "busy"));
                    call.resolve(r);
                    return;
                }
                hands.start(job);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "check failed" : e.getMessage());
            }
        });
    }

    private static JSObject fail(String step, String reason) {
        JSObject f = new JSObject();
        f.put("step", step == null ? "?" : step);
        f.put("reason", reason == null ? "?" : reason);
        return f;
    }

    /** The number of the call that started at `at` (the robot finds its row by it; it never leaves this class). */
    private String numberOf(long at) {
        String[] cols = { CallLog.Calls.NUMBER };
        String[] args = { String.valueOf(at) };
        try (Cursor c = getContext().getContentResolver().query(CallLog.Calls.CONTENT_URI, cols, CallLog.Calls.DATE + " = ?", args, null)) {
            return c != null && c.moveToFirst() && !c.isNull(0) ? c.getString(0) : null;
        }
    }

    /** Why the robot can't take the screen now (null: it can): off, a call going on, the screen off or locked. */
    private String robotBusy() {
        Context c = getContext();
        if (!CallRobot.ready(c) || CallRobotService.instance == null) return "off";
        if (CallRobotService.inCall(c)) return "in-call";
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        if (pm != null && !pm.isInteractive()) return "screen-off";
        KeyguardManager km = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
        if (km != null && km.isKeyguardLocked()) return "locked";
        if (CallRobot.current() != null) return "busy";
        return null;
    }

    /**
     * The robot takes the recording of a client call that just ended: `at` (its time in the calls list) and `phone` (the
     * client's number, from the page) must be the newest call of the list — the robot opens the newest row. Answers
     * { ok, id (negative: the robot's file, for read), bytes, ext, seconds } or { ok: false, step, reason, dump }.
     */
    @PluginMethod
    public void robot(PluginCall call) {
        final Long at = call.getLong("at");
        final String phone = normalizePhone(call.getString("phone"));
        if (at == null || phone == null) {
            call.reject("at, phone");
            return;
        }
        if (!granted("calls") || !CallRobot.DIALER.equals(defaultDialer()) || !CallRobot.tested(getContext())) {
            call.reject("not here");
            return;
        }
        worker.execute(() -> {
            try {
                File had = CallRobot.fileOf(getContext(), at);
                if (had != null) {
                    call.resolve(robotOk(at, had, 0));
                    return;
                }
                // the newest call of the list (the robot opens the newest row): the one the page names
                String[] cols = { CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.DURATION, CallLog.Calls.TYPE };
                long seconds;
                try (Cursor c = getContext().getContentResolver().query(CallLog.Calls.CONTENT_URI, cols, null, null, CallLog.Calls.DATE + " DESC")) {
                    if (c == null || !c.moveToFirst()) {
                        call.resolve(fail("start", "no-call"));
                        return;
                    }
                    int type = c.getInt(3);
                    boolean answered = (type == CallLog.Calls.OUTGOING_TYPE || type == CallLog.Calls.INCOMING_TYPE) && c.getLong(2) >= MIN_SECONDS;
                    if (c.getLong(1) != at || !answered || !phone.equals(normalizePhone(c.isNull(0) ? null : c.getString(0)))) {
                        call.resolve(fail("start", "not-newest"));
                        return;
                    }
                    seconds = c.getLong(2);
                }
                String busy = robotBusy();
                if (busy != null) {
                    call.resolve(fail("start", busy));
                    return;
                }
                CallRobot.Job job = new CallRobot.Job(at, seconds, phone, false, res -> {
                    if (res.ok && res.file != null) {
                        call.resolve(robotOk(at, res.file, res.seconds));
                        return;
                    }
                    JSObject f = fail(res.step, res.reason);
                    if (res.dump != null) f.put("dump", res.dump);
                    call.resolve(f);
                });
                CallRobotService hands = CallRobotService.instance;
                if (hands == null || !CallRobot.begin(job)) {
                    call.resolve(fail("start", hands == null ? "off" : "busy"));
                    return;
                }
                hands.start(job);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "robot failed" : e.getMessage());
            }
        });
    }

    private JSObject robotOk(long at, File f, long seconds) {
        readable.add(-at);
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("id", -at);
        r.put("bytes", f.length());
        String name = f.getName();
        r.put("ext", name.substring(name.lastIndexOf('.') + 1));
        if (seconds > 0) r.put("seconds", seconds);
        return r;
    }

    /** A robot's file, once Pilotix has it (or left it): dropped from the phone. Only the robot's own files. */
    @PluginMethod
    public void forget(PluginCall call) {
        final Long id = call.getLong("id");
        if (id == null || id >= 0) {
            call.reject("not allowed");
            return;
        }
        File f = CallRobot.fileOf(getContext(), -id);
        if (f != null) f.delete();
        readable.remove(id);
        call.resolve();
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

    /** The calls answered a few seconds since `since` (ms): how many — no number is read. */
    @PluginMethod
    public void count(PluginCall call) {
        final long since = call.getLong("since", 0L);
        final int min = call.getInt("minSeconds", MIN_SECONDS);
        if (!granted("calls")) {
            JSObject r = new JSObject();
            r.put("count", 0);
            call.resolve(r);
            return;
        }
        worker.execute(() -> {
            try {
                String[] cols = { CallLog.Calls._ID };
                try (Cursor c = getContext().getContentResolver().query(CallLog.Calls.CONTENT_URI, cols, answeredSince(), answeredArgs(since, min), null)) {
                    JSObject r = new JSObject();
                    r.put("count", c == null ? 0 : c.getCount());
                    call.resolve(r);
                }
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "count failed" : e.getMessage());
            }
        });
    }

    private static String answeredSince() {
        return CallLog.Calls.DATE + " >= ? AND " + CallLog.Calls.DURATION + " >= ? AND " + CallLog.Calls.TYPE + " IN (?, ?)";
    }

    private static String[] answeredArgs(long since, int min) {
        return new String[] {
            String.valueOf(since),
            String.valueOf(min),
            String.valueOf(CallLog.Calls.INCOMING_TYPE),
            String.valueOf(CallLog.Calls.OUTGOING_TYPE)
        };
    }

    /**
     * The calls since `since` (ms), oldest first, with one of the `numbers` the page gives (written like Pilotix writes
     * them: 0XXXXXXXXX), each with its recording when the phone's recorder made one. The recordings are shared out among
     * ALL the calls of that time, personal ones too, each file to the call it fits best (its time and its length): a
     * personal call's recording never goes to a client's call. Only the client calls leave this class.
     */
    @PluginMethod
    public void pending(PluginCall call) {
        final long since = call.getLong("since", 0L);
        final int min = call.getInt("minSeconds", MIN_SECONDS);
        final Set<String> numbers = new HashSet<>();
        JSArray given = call.getArray("numbers");
        try {
            if (given != null) for (Object o : given.toList()) if (o != null) numbers.add(String.valueOf(o));
        } catch (Exception e) {
            call.reject("numbers");
            return;
        }
        final boolean audio = granted(audioAlias());
        if (!granted("calls") || numbers.isEmpty()) {
            JSObject r = new JSObject();
            r.put("calls", new JSArray());
            call.resolve(r);
            return;
        }
        worker.execute(() -> {
            try {
                // every call of the list from 15 minutes before `since`, whatever its length or kind (missed, refused,
                // a few seconds, blocked): the files are shared out among all of them
                List<Call> calls = new ArrayList<>();
                String[] cols = { CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.DURATION, CallLog.Calls.TYPE };
                String[] args = { String.valueOf(since - SHARE_BEFORE_MS) };
                try (Cursor c = getContext().getContentResolver().query(CallLog.Calls.CONTENT_URI, cols, CallLog.Calls.DATE + " >= ?", args, CallLog.Calls.DATE + " ASC")) {
                    while (c != null && c.moveToNext() && calls.size() < MAX_ALL_CALLS) {
                        Call one = new Call();
                        one.phone = normalizePhone(c.isNull(0) ? null : c.getString(0));
                        one.at = c.getLong(1);
                        one.seconds = c.isNull(2) ? 0 : c.getLong(2);
                        int type = c.getInt(3);
                        one.out = type == CallLog.Calls.OUTGOING_TYPE;
                        one.answered = (type == CallLog.Calls.OUTGOING_TYPE || type == CallLog.Calls.INCOMING_TYPE) && one.seconds >= min && one.at >= since;
                        calls.add(one);
                    }
                }
                if (audio && !calls.isEmpty()) shareOut(calls, audioFiles((since - SHARE_BEFORE_MS) / 1000 - 60, System.currentTimeMillis() / 1000 + 60));
                // the robot's files (CallRobot): each one its own call's, by the call's start
                CallRobot.clean(getContext());
                for (Call one : calls) {
                    if (one.file != null || !one.answered) continue;
                    File f = CallRobot.fileOf(getContext(), one.at);
                    if (f == null) continue;
                    Rec r = new Rec();
                    r.id = -one.at;
                    r.bytes = f.length();
                    r.ext = extOf(f.getName());
                    one.file = r;
                }
                JSArray out = new JSArray();
                int n = 0;
                for (Call one : calls) {
                    // only the answered calls with the agent's own clients leave
                    if (!one.answered || one.phone == null || !numbers.contains(one.phone) || n >= MAX_CALLS) continue;
                    n++;
                    JSObject o = new JSObject();
                    o.put("phone", one.phone);
                    o.put("at", one.at);
                    o.put("seconds", one.seconds);
                    o.put("dir", one.out ? "out" : "in");
                    if (one.file != null) {
                        readable.add(one.file.id);
                        JSObject f = new JSObject();
                        f.put("id", one.file.id);
                        f.put("bytes", one.file.bytes);
                        if (one.file.ext != null) f.put("ext", one.file.ext);
                        if (one.file.ms > 0) f.put("seconds", one.file.ms / 1000);
                        o.put("rec", f);
                    }
                    out.put(o);
                }
                JSObject r = new JSObject();
                r.put("calls", out);
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "pending failed" : e.getMessage());
            }
        });
    }

    /** A piece of a recording `pending` gave: `length` bytes from `offset`, base64. */
    @PluginMethod
    public void read(PluginCall call) {
        final Long id = call.getLong("id");
        final long offset = call.getLong("offset", 0L);
        final int length = call.getInt("length", 0);
        if (id == null || !readable.contains(id) || offset < 0 || length <= 0 || length > MAX_READ) {
            call.reject("not allowed");
            return;
        }
        worker.execute(() -> {
            Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id);
            File robot = id < 0 ? CallRobot.fileOf(getContext(), -id) : null;
            try (InputStream in = id < 0 ? (robot == null ? null : new FileInputStream(robot)) : getContext().getContentResolver().openInputStream(uri)) {
                if (in == null) throw new java.io.IOException("cannot open");
                long left = offset;
                byte[] scratch = new byte[65536];
                while (left > 0) {
                    long k = in.skip(left);
                    if (k <= 0) {
                        int r = in.read(scratch, 0, (int) Math.min(scratch.length, left));
                        if (r < 0) break;
                        k = r;
                    }
                    left -= k;
                }
                byte[] buf = new byte[length];
                int got = 0;
                while (got < length && left == 0) {
                    int k = in.read(buf, got, length - got);
                    if (k < 0) break;
                    got += k;
                }
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(buf, 0, got, Base64.NO_WRAP));
                r.put("bytes", got);
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "read failed" : e.getMessage());
            }
        });
    }

    /** A call of the phone's list: its number (null: not an Algerian one), start, length, way, and the file it got. */
    private static final class Call {
        String phone;
        long at;
        long seconds;
        boolean out;
        /** answered (made or received), a few seconds at least, since the time asked: one that may leave */
        boolean answered;
        Rec file;
    }

    /** An audio file of the phone: its id, size, length, when it was added (s), a recorder's folder or not, its kind. */
    private static final class Rec {
        long id;
        long bytes;
        long ms;
        long added;
        boolean named;
        String ext;
    }

    /** The audio files added in that time (never their name or folder: only whether the folder looks like a recorder's). */
    private List<Rec> audioFiles(long fromSec, long toSec) {
        List<Rec> out = new ArrayList<>();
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
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.MIME_TYPE
        };
        String where = MediaStore.MediaColumns.DATE_ADDED + " >= ? AND " + MediaStore.MediaColumns.DATE_ADDED + " <= ?";
        String[] args = { String.valueOf(fromSec), String.valueOf(toSec) };
        try (Cursor c = cr.query(uri, cols, where, args, null)) {
            while (c != null && c.moveToNext() && out.size() < MAX_FILES) {
                Rec f = new Rec();
                f.id = c.getLong(0);
                f.added = c.isNull(1) ? 0 : c.getLong(1);
                f.ms = c.isNull(2) ? 0 : c.getLong(2);
                f.bytes = c.isNull(3) ? 0 : c.getLong(3);
                if (f.bytes <= 0) continue;
                f.named = looksLikeCalls(c.isNull(4) ? "" : c.getString(4));
                String ext = extOf(c.isNull(5) ? null : c.getString(5));
                f.ext = ext != null ? ext : extOfMime(c.isNull(6) ? null : c.getString(6));
                out.add(f);
            }
        }
        return out;
    }

    /**
     * How well a file fits a call (lower is better), or -1: not this call's file. Added from a minute before the call to
     * 10 minutes after its end (2 minutes outside a recorder's folder), and as long as the call: within 5 s or 15 % in a
     * recorder's folder (20 s at most), within 3 s or 10 % elsewhere; a file of unknown length only in a recorder's
     * folder, added within 2 minutes of the call's end.
     */
    static long fit(Call c, Rec f) {
        long s0 = c.at / 1000;
        long end = s0 + c.seconds;
        if (f.added < s0 - 60 || f.added > end + (f.named ? 600 : 120)) return -1;
        long lenDiff;
        if (f.ms > 0) {
            lenDiff = Math.abs(f.ms / 1000 - c.seconds);
            long tolerance = f.named ? Math.min(20, Math.max(5, c.seconds * 15 / 100)) : Math.max(3, c.seconds / 10);
            if (lenDiff > tolerance) return -1;
        } else {
            if (!f.named || Math.abs(f.added - end) > 120) return -1;
            lenDiff = 30;
        }
        long when = Math.min(Math.abs(f.added - end), Math.abs(f.added - s0));
        return when + lenDiff * 3 + (f.named ? 0 : 100_000);
    }

    /** Each file to the call it fits best, the best pairs first; a call gets one file at most, a file one call. */
    static void shareOut(List<Call> calls, List<Rec> files) {
        List<long[]> pairs = new ArrayList<>();
        for (int i = 0; i < calls.size(); i++)
            for (int j = 0; j < files.size(); j++) {
                long score = fit(calls.get(i), files.get(j));
                if (score >= 0) pairs.add(new long[] { score, i, j });
            }
        pairs.sort((a, b) -> Long.compare(a[0], b[0]));
        boolean[] given = new boolean[files.size()];
        for (long[] p : pairs) {
            Call c = calls.get((int) p[1]);
            if (c.file != null || given[(int) p[2]]) continue;
            c.file = files.get((int) p[2]);
            given[(int) p[2]] = true;
        }
    }

    /** A sound type's kind (audio/mp4 → m4a…), when the file's name has none. */
    private static String extOfMime(String mime) {
        if (mime == null) return null;
        switch (mime.toLowerCase(Locale.ROOT)) {
            case "audio/mp4":
            case "audio/m4a":
            case "audio/x-m4a":
                return "m4a";
            case "audio/aac":
                return "aac";
            case "audio/amr":
                return "amr";
            case "audio/mpeg":
            case "audio/mp3":
                return "mp3";
            case "audio/3gpp":
                return "3gp";
            case "audio/ogg":
                return "ogg";
            case "audio/opus":
                return "opus";
            case "audio/wav":
            case "audio/x-wav":
                return "wav";
            case "audio/webm":
                return "webm";
            default:
                return null;
        }
    }

    /**
     * An Algerian number as Pilotix writes it (shared normalizePhone): 0XXXXXXXXX, from +213, 00213, 213, spaces and
     * dashes. Null: not one.
     */
    static String normalizePhone(String input) {
        if (input == null) return null;
        String d = input.replaceAll("[^0-9+]", "");
        if (d.startsWith("+213")) d = "0" + d.substring(4);
        else if (d.startsWith("00213")) d = "0" + d.substring(5);
        else if (d.startsWith("213") && (d.length() == 12 || d.length() == 13)) d = "0" + d.substring(3);
        d = d.replaceAll("[^0-9]", "");
        if (d.startsWith("00") && (d.length() == 11 || d.length() == 10)) d = d.substring(1);
        if (d.length() == 9 && d.matches("[5-7].*")) d = "0" + d;
        if (d.matches("0[5-7][0-9]{8}")) return d;
        if (d.matches("0[2-4][0-9]{7}")) return d;
        return null;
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
