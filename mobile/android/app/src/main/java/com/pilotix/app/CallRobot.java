package com.pilotix.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.File;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The Pilotix robot (the owner, 12 Dec 2026: « DO PILOTIX ROBOT NOW »). On a phone whose calling app is Google's
 * « Téléphone », its recordings stay in that app's own locked space: no other app can read them. Right after a call with
 * one of the agent's clients, the robot (CallRobotService, an accessibility service the agent turns on) opens that
 * app's call list, opens the call, taps « Partager » under its recording and picks Pilotix; RecordingShareActivity
 * keeps the file in Pilotix's own space, and the website sends it like any other recording (lib/callSync).
 *
 * One job at a time, here: what it is, where it is, how it ended. Nothing is read outside a job; during one (a few
 * seconds), the robot sees the screen to find Google's app and the share sheet.
 */
final class CallRobot {

    static final String DIALER = "com.google.android.dialer";
    static final String DIR = "callrobot";
    /** a whole job, and one of its steps, at most */
    static final long JOB_MS = 35_000L;
    static final long STEP_MS = 9_000L;
    /** what Pilotix keeps of a call at most (shared CALLREC.maxBytes) */
    static final long MAX_BYTES = 40_000_000L;
    /** the robot's files are dropped after this (sent long before, or never a client's call) */
    static final long KEEP_MS = 4L * 86_400_000L;
    private static final String PREFS = "callrobot";

    interface Done {
        void done(Result r);
    }

    /** How a job ended: the file (ok), or the step it stopped at, why, and what the screen showed (no digit). */
    static final class Result {
        boolean ok;
        String step;
        String reason;
        String dump;
        File file;
        long seconds;
        long bytes;
        String ext;

        static Result fail(String step, String reason) {
            Result r = new Result();
            r.step = step;
            r.reason = reason;
            return r;
        }
    }

    /** One call's recording to fetch: its start (the calls list's time), length, its number (to find its row on the screen). */
    static final class Job {

        final long at;
        final long seconds;
        final String digits;
        /** the phone check (Mon profil › Appels): its file is measured, then dropped */
        final boolean test;
        final Done done;
        final long started = SystemClock.uptimeMillis();
        volatile String step = "open";
        volatile long stepAt = started;
        /** the call's row in Google's list (found by its number), its tab tapped once, the share sheet scrolled */
        volatile AccessibilityNodeInfo row;
        volatile boolean tabTapped;
        volatile int scrolls;
        volatile long tappedAt;
        /** the share sheet's file: taken once (a second « Pilotix » from anywhere is refused) */
        final AtomicBoolean claimed = new AtomicBoolean();

        Job(long at, long seconds, String digits, boolean test, Done done) {
            this.at = at;
            this.seconds = seconds;
            this.digits = digits;
            this.test = test;
            this.done = done;
        }
    }

    private static Job job;

    static synchronized Job current() {
        // a job nobody ended (the app stopped in the middle): forgotten
        if (job != null && SystemClock.uptimeMillis() - job.started > JOB_MS + 15_000L) job = null;
        return job;
    }

    static synchronized boolean begin(Job j) {
        if (current() != null) return false;
        job = j;
        return true;
    }

    /** Ends a job once (the first end counts): its caller hears how it went. */
    static void end(Job j, Result r) {
        synchronized (CallRobot.class) {
            if (job != j) return;
            job = null;
        }
        try {
            j.done.done(r);
        } catch (RuntimeException ignored) {
            // the page left meanwhile
        }
    }

    static void step(Job j, String s) {
        j.step = s;
        j.stepAt = SystemClock.uptimeMillis();
    }

    /** The agent turned the robot on in Android's accessibility settings. */
    static boolean enabled(Context c) {
        String on = Settings.Secure.getString(c.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        if (on == null || on.isEmpty()) return false;
        ComponentName me = new ComponentName(c, CallRobotService.class);
        String full = me.flattenToString();
        String small = me.flattenToShortString();
        for (String s : on.split(":")) if (s.equalsIgnoreCase(full) || s.equalsIgnoreCase(small)) return true;
        return false;
    }

    /** On, and running now (Android started it). */
    static boolean ready(Context c) {
        return enabled(c) && CallRobotService.instance != null;
    }

    static File dir(Context c) {
        File d = new File(c.getFilesDir(), DIR);
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    /** The robot's file of the call that started at `at`, or null. */
    static File fileOf(Context c, long at) {
        File[] fs = dir(c).listFiles();
        if (fs == null) return null;
        String p = at + ".";
        for (File f : fs) if (f.getName().startsWith(p) && !f.getName().endsWith(".part")) return f;
        return null;
    }

    /** Drops the files older than KEEP_MS (and the pieces of a copy that stopped). */
    static void clean(Context c) {
        File[] fs = dir(c).listFiles();
        if (fs == null) return;
        long old = System.currentTimeMillis() - KEEP_MS;
        for (File f : fs) if (f.lastModified() < old || (f.getName().endsWith(".part") && f.lastModified() < System.currentTimeMillis() - 600_000L)) f.delete();
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The robot's test passed on this phone (Mon profil › Appels): only then does it take the client calls. */
    static boolean tested(Context c) {
        return prefs(c).getBoolean("tested", false);
    }

    static void setTested(Context c, boolean v) {
        prefs(c).edit().putBoolean("tested", v).apply();
    }

    /** « 0555 12 34 56 », « +213 555… » → its last 8 digits (enough to know the number on a screen), or null. */
    static String last8(String s) {
        if (s == null) return null;
        String d = s.replaceAll("[^0-9]", "");
        return d.length() >= 8 ? d.substring(d.length() - 8) : null;
    }

    /** How far a recording's length may be from its call's (seconds): within 3 s or 10 %, 10 s at most. */
    static long tolerance(long seconds) {
        return Math.min(10, Math.max(3, seconds / 10));
    }

    private CallRobot() {}
}
