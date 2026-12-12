package com.pilotix.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Rect;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.CallLog;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * The Pilotix robot's hands (CallRobot says what it is for). A job, on the main thread:
 *  1. list: Google's « Téléphone » opens on its calls list; the call's row, found by its number only (never guessed: a
 *     row shown by a contact's name stops the robot), is opened with its own « expand » action, else a tap on the row
 *     itself — never on a call button;
 *  2. share: « Partager » under that call's recording (the closest one below the row);
 *  3. chooser: « Pilotix » in the share sheet (scrolled down when it is further);
 *  4. receive: RecordingShareActivity keeps the file and brings Pilotix back.
 * Outside a job it reads nothing and watches Google's app only. A stopped job brings Pilotix back too, with what the
 * screen showed, every digit hidden (dump: for the Doctor, to fix the robot when Google changes its app).
 * Safety: a call screen (or a call ringing) during a job stops it at once, with no tap and Google's app left in front,
 * so the agent sees it: the robot never hangs up a call, and never stays on a screen with a call going on.
 * Privacy: the report keeps the words of buttons and tabs; in the calls list, only words the robot looks for (share,
 * record…) — every other text there (a name, a number) is only its length; other apps' windows: no words at all.
 */
public class CallRobotService extends AccessibilityService {

    static volatile CallRobotService instance;

    private static final Pattern SHARE = Pattern.compile("(?i)(partager|share|مشاركة|compartir|teilen|condividi|paylaş)");
    private static final Pattern RECORDING = Pattern.compile("(?i)(enregistr|record|تسجيل|grabaci|aufnahme|registraz)");
    private static final Pattern PLAY = Pattern.compile("(?i)(lire|lecture|écouter|play|تشغيل|reproducir|wiedergabe)");
    private static final Pattern CONTACT = Pattern.compile("(?i)(contact|جهة)");
    /** an action named « call » (the row would call the client): only an action's name, or words that start with it */
    private static final Pattern CALL = Pattern.compile("(?i)(appeler|rappeler|\\bcall\\b|اتصال|اتصل|الاتصال|llamar|anrufen)");
    private static final Pattern STARTS_CALL = Pattern.compile("(?i)^\\s*(appeler|rappeler|call|اتصال|اتصل|الاتصال|llamar|anrufen)\\b");
    private static final Pattern END_CALL = Pattern.compile("(?i)(raccrocher|terminer l.appel|end call|hang up|إنهاء|colgar|auflegen)");
    /** the calls list's tab (only a tab: a contact's « Domicile »/« Home » line is never one) */
    private static final Pattern RECENTS = Pattern.compile("(?i)(récents|recents|historique|history|accueil|home|الأخيرة|السجل|recientes)");
    private static final Pattern TAB = Pattern.compile("(?i)(tab|navigation)");
    private static final Pattern EXPAND = Pattern.compile("(?i)(développer|détails|details|expand|التفاصيل|توسيع)");
    /** what the report keeps the words of, in the calls list */
    private static final Pattern KNOWN = Pattern.compile("(?i)(partager|share|مشاركة|enregistr|record|تسجيل|lire|lecture|play|تشغيل|développer|détails|details|expand|appeler|call|اتصال|raccrocher|supprimer|delete|حذف)");
    private static final int MAX_NODES = 4000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tick = this::tick;

    @Override
    protected void onServiceConnected() {
        instance = this;
        quiet();
    }

    @Override
    public boolean onUnbind(Intent intent) {
        instance = null;
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        instance = null;
        super.onDestroy();
    }

    @Override
    public void onInterrupt() {}

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (CallRobot.current() == null) return;
        main.removeCallbacks(tick);
        main.postDelayed(tick, 150);
    }

    /** Idle: Google's app only (nothing is read outside a job). */
    private void quiet() {
        packages(new String[] { CallRobot.DIALER });
    }

    /** A job: every window, to find the share sheet wherever the phone has it. */
    private void wide() {
        packages(null);
    }

    private void packages(String[] names) {
        try {
            AccessibilityServiceInfo info = getServiceInfo();
            if (info == null) return;
            info.packageNames = names;
            setServiceInfo(info);
        } catch (RuntimeException ignored) {
            // the service is going away
        }
    }

    /** Starts a job (from any thread). */
    void start(CallRobot.Job j) {
        main.post(() -> {
            wide();
            open(j);
            main.postDelayed(tick, 700);
        });
    }

    /** Google's app on its calls list (else its own first screen: the list's tab is found then). */
    private void open(CallRobot.Job j) {
        CallRobot.step(j, "list");
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setType(CallLog.Calls.CONTENT_TYPE);
            i.setPackage(CallRobot.DIALER);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (ActivityNotFoundException | SecurityException e) {
            Intent launch = getPackageManager().getLaunchIntentForPackage(CallRobot.DIALER);
            if (launch == null) {
                fail(j, "open", "no-dialer");
                return;
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(launch);
        }
    }

    private void tick() {
        CallRobot.Job j = CallRobot.current();
        if (j == null) {
            quiet();
            return;
        }
        long now = SystemClock.uptimeMillis();
        // the file is being copied (RecordingShareActivity): only the whole job's time
        if (now - j.started > CallRobot.JOB_MS || (!"receive".equals(j.step) && now - j.stepAt > CallRobot.STEP_MS)) {
            fail(j, j.step, "time");
            return;
        }
        try {
            if (callGoingOn(j)) return;
            switch (j.step) {
                case "list":
                    list(j);
                    break;
                case "share":
                    share(j);
                    break;
                case "chooser":
                    chooser(j);
                    break;
                default:
                    // « receive »: RecordingShareActivity ends the job
                    break;
            }
        } catch (RuntimeException e) {
            fail(j, j.step, "crash " + e.getClass().getSimpleName());
            return;
        }
        if (CallRobot.current() == j) {
            main.removeCallbacks(tick);
            main.postDelayed(tick, 400);
        }
    }

    /**
     * A call going on or ringing (the phone's sound mode), or a call screen in Google's app: the job stops at once, with
     * no tap, and Google's app stays in front so the agent sees the call (the robot never hangs up, never hides a call).
     */
    private boolean callGoingOn(CallRobot.Job j) {
        boolean call = inCall(this);
        if (!call) {
            for (AccessibilityNodeInfo r : roots(CallRobot.DIALER)) {
                if (find(r, n -> n.isVisibleToUser() && matches(n, END_CALL)) != null) {
                    call = true;
                    break;
                }
            }
        }
        if (!call) return false;
        stop(j, j.step, "call-screen", false);
        return true;
    }

    static boolean inCall(Context c) {
        AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return false;
        int m = am.getMode();
        return m == AudioManager.MODE_IN_CALL || m == AudioManager.MODE_IN_COMMUNICATION || m == AudioManager.MODE_RINGTONE;
    }

    private void list(CallRobot.Job j) {
        List<AccessibilityNodeInfo> rs = roots(CallRobot.DIALER);
        if (rs.isEmpty()) return;
        AccessibilityNodeInfo row = row(rs, j);
        if (row == null) {
            // the app opened on another tab: its calls list (« Récents », « Accueil »…), a tab only
            if (SystemClock.uptimeMillis() - j.stepAt > 1500 && !j.tabTapped) {
                for (AccessibilityNodeInfo r : rs) {
                    AccessibilityNodeInfo tab = find(r, n -> n.isVisibleToUser() && matches(n, RECENTS) && isTab(n) && !startsCall(n));
                    if (tab != null) {
                        j.tabTapped = true;
                        tap(j, tab);
                        return;
                    }
                }
            }
            return;
        }
        j.row = row;
        // already open (the agent looked at it): its recording's « Partager » right under it
        if (shareNear(row) != null || openRow(j, row)) CallRobot.step(j, "share");
    }

    /** The call's row, by its number's last digits only (a row shown by a name is never guessed). */
    private AccessibilityNodeInfo row(List<AccessibilityNodeInfo> rs, CallRobot.Job j) {
        final String want = CallRobot.last8(j.digits);
        if (want == null) return null;
        for (AccessibilityNodeInfo r : rs) {
            AccessibilityNodeInfo hit = find(r, n -> n.isVisibleToUser() && endsWith(digitsOf(n), want));
            if (hit != null) return rowOf(hit);
        }
        return null;
    }

    /** A tab of the app's bar (« Récents »…): its kind or a parent's says so. */
    private static boolean isTab(AccessibilityNodeInfo n) {
        AccessibilityNodeInfo p = n;
        for (int up = 0; p != null && up < 3; up++, p = p.getParent()) {
            CharSequence c = p.getClassName();
            String id = p.getViewIdResourceName();
            if ((c != null && TAB.matcher(c).find()) || (id != null && TAB.matcher(id).find())) return true;
        }
        return false;
    }

    /** Opens the row: its « expand » action, else one named like it, else a tap on the row — never a call. */
    private boolean openRow(CallRobot.Job j, AccessibilityNodeInfo row) {
        int expand = AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND.getId();
        for (AccessibilityNodeInfo n = row; n != null; n = n.getParent()) {
            if (has(n, expand)) {
                j.tappedAt = SystemClock.uptimeMillis();
                return n.performAction(expand);
            }
            if (n.getParent() != null && isList(n.getParent())) break;
        }
        AccessibilityNodeInfo target = row.isClickable() ? row : clickableInside(row);
        if (target == null) return false;
        for (AccessibilityNodeInfo.AccessibilityAction a : target.getActionList()) {
            CharSequence label = a.getLabel();
            if (label == null) continue;
            if (CALL.matcher(label).find() && !EXPAND.matcher(label).find()) {
                // a tap here would call the client: the robot stops (its report shows the row)
                fail(j, "list", "row-calls");
                return false;
            }
        }
        if (startsCall(target)) {
            fail(j, "list", "row-calls");
            return false;
        }
        return tap(j, target);
    }

    private void share(CallRobot.Job j) {
        AccessibilityNodeInfo row = j.row;
        if (row == null || !row.refresh()) {
            // the row moved (the list was drawn again): found again by its number
            row = row(roots(CallRobot.DIALER), j);
            j.row = row;
        }
        if (row == null) return;
        AccessibilityNodeInfo s = shareNear(row);
        if (s == null) return; // the row is opening: until the step's time
        if (tap(j, s)) CallRobot.step(j, "chooser");
    }

    /**
     * « Partager » of that row's recording: the closest one at or below the row on the screen (another call's, opened
     * further down or up, is farther), never a contact's; next to « record » or a play button counts more.
     */
    private AccessibilityNodeInfo shareNear(AccessibilityNodeInfo row) {
        Rect rb = new Rect();
        row.getBoundsInScreen(rb);
        AccessibilityNodeInfo best = null;
        long bestScore = Long.MAX_VALUE;
        for (AccessibilityNodeInfo r : roots(CallRobot.DIALER)) {
            List<AccessibilityNodeInfo> all = new ArrayList<>();
            collect(r, n -> n.isVisibleToUser() && n.isEnabled() && matches(n, SHARE) && !matches(n, CONTACT), all);
            for (AccessibilityNodeInfo n : all) {
                Rect b = new Rect();
                n.getBoundsInScreen(b);
                long below = b.top - (long) rb.top;
                // above the row, or more than a screen's half below it: another row's
                if (below < 0 || below > 1400) continue;
                long score = below;
                if (matches(n, RECORDING)) score -= 300;
                AccessibilityNodeInfo parent = n.getParent();
                if (parent != null && (find(parent, x -> matches(x, PLAY) || matches(x, RECORDING)) != null)) score -= 200;
                if (score < bestScore) {
                    bestScore = score;
                    best = n;
                }
            }
        }
        return best;
    }

    private void chooser(CallRobot.Job j) {
        List<AccessibilityNodeInfo> rs = rootsAll();
        for (AccessibilityNodeInfo r : rs) {
            if (CallRobot.DIALER.contentEquals(pkg(r)) || getPackageName().contentEquals(pkg(r))) continue;
            AccessibilityNodeInfo p = find(r, n -> n.isVisibleToUser() && "Pilotix".equalsIgnoreCase(words(n).trim()));
            if (p != null) {
                if (tap(j, p)) CallRobot.step(j, "receive");
                return;
            }
        }
        // not seen yet: further down the sheet (a few times, a moment apart)
        if (j.scrolls < 5 && SystemClock.uptimeMillis() - j.stepAt > 1200L * (j.scrolls + 1)) {
            for (AccessibilityNodeInfo r : rs) {
                if (CallRobot.DIALER.contentEquals(pkg(r)) || getPackageName().contentEquals(pkg(r))) continue;
                AccessibilityNodeInfo sc = find(r, n -> n.isScrollable() && n.isVisibleToUser());
                if (sc != null) {
                    sc.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                    j.scrolls++;
                    return;
                }
            }
        }
    }

    /** The job stops: what the screen shows (no digit, no name), Pilotix back in front, the caller told. */
    void fail(CallRobot.Job j, String step, String reason) {
        stop(j, step, reason, true);
    }

    /** `front`: Pilotix back in front (not with a call going on: the agent must see it). */
    private void stop(CallRobot.Job j, String step, String reason, boolean front) {
        CallRobot.Result r = CallRobot.Result.fail(step, reason);
        try {
            r.dump = dump();
        } catch (RuntimeException ignored) {
            r.dump = null;
        }
        if (front && !back(this)) performGlobalAction(GLOBAL_ACTION_BACK);
        quiet();
        CallRobot.end(j, r);
    }

    /** Pilotix in front again (its page as it was); false: Android refused. */
    static boolean back(Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        try {
            c.startActivity(i);
            return true;
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    // ------------------------------------------------------------------ taps

    private boolean tap(CallRobot.Job j, AccessibilityNodeInfo n) {
        j.tappedAt = SystemClock.uptimeMillis();
        AccessibilityNodeInfo c = clickable(n);
        if (c != null && c.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
        Rect b = new Rect();
        n.getBoundsInScreen(b);
        if (b.isEmpty()) return false;
        Path p = new Path();
        p.moveTo(b.exactCenterX(), b.exactCenterY());
        return dispatchGesture(new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(p, 0, 60)).build(), null, null);
    }

    // ------------------------------------------------------------------ the screen

    private List<AccessibilityNodeInfo> roots(String pkg) {
        List<AccessibilityNodeInfo> out = new ArrayList<>();
        for (AccessibilityNodeInfo r : rootsAll()) if (pkg.contentEquals(pkg(r))) out.add(r);
        return out;
    }

    private List<AccessibilityNodeInfo> rootsAll() {
        List<AccessibilityNodeInfo> out = new ArrayList<>();
        try {
            for (AccessibilityWindowInfo w : getWindows()) {
                AccessibilityNodeInfo r = w.getRoot();
                if (r != null) out.add(r);
            }
        } catch (RuntimeException ignored) {
            // windows are changing
        }
        if (out.isEmpty()) {
            AccessibilityNodeInfo a = getRootInActiveWindow();
            if (a != null) out.add(a);
        }
        return out;
    }

    private static CharSequence pkg(AccessibilityNodeInfo n) {
        CharSequence p = n.getPackageName();
        return p == null ? "" : p;
    }

    private static String words(AccessibilityNodeInfo n) {
        CharSequence t = n.getText();
        CharSequence d = n.getContentDescription();
        return (t == null ? "" : t.toString()) + (d == null ? "" : (t == null ? "" : " ") + d);
    }

    private static boolean matches(AccessibilityNodeInfo n, Pattern p) {
        String id = n.getViewIdResourceName();
        return p.matcher(words(n)).find() || (id != null && p.matcher(id.replace('_', ' ')).find());
    }

    /** A button that calls: its words start with « Appeler », « Call »… */
    private static boolean startsCall(AccessibilityNodeInfo n) {
        return STARTS_CALL.matcher(words(n)).find();
    }

    /** The digits a text holds, Arabic ones too (« ٠٥٥٥ » → « 0555 »). */
    private static String digitsOf(AccessibilityNodeInfo n) {
        return latin(words(n)).replaceAll("[^0-9]", "");
    }

    /** Every kind of digit (Arabic, Persian, full-width…) as 0-9. */
    static String latin(String s) {
        StringBuilder b = new StringBuilder(s.length());
        for (char ch : s.toCharArray()) {
            int d = Character.isDigit(ch) ? Character.digit(ch, 10) : -1;
            b.append(d >= 0 ? (char) ('0' + d) : ch);
        }
        return b.toString();
    }

    private static boolean endsWith(String digits, String want) {
        if (digits.length() < want.length()) return false;
        // « 0555 12 34 56 » or a longer text with the number at its end or alone
        return digits.endsWith(want) || digits.contains(want) && digits.length() <= 14;
    }



    private static boolean has(AccessibilityNodeInfo n, int action) {
        for (AccessibilityNodeInfo.AccessibilityAction a : n.getActionList()) if (a.getId() == action) return true;
        return false;
    }

    private static boolean isList(AccessibilityNodeInfo n) {
        if (n == null) return false;
        CharSequence c = n.getClassName();
        String s = c == null ? "" : c.toString();
        return n.isScrollable() || s.endsWith("RecyclerView") || s.endsWith("ListView");
    }

    /** The node itself or its nearest parent that can be tapped. */
    private static AccessibilityNodeInfo clickable(AccessibilityNodeInfo n) {
        for (AccessibilityNodeInfo p = n; p != null; p = p.getParent()) if (p.isClickable()) return p;
        return null;
    }

    private static AccessibilityNodeInfo clickableInside(AccessibilityNodeInfo n) {
        return find(n, x -> x != n && x.isClickable() && !startsCall(x));
    }

    /** From a text in a row up to the row: the node right under the list, or the first that can be tapped. */
    private static AccessibilityNodeInfo rowOf(AccessibilityNodeInfo n) {
        AccessibilityNodeInfo best = null;
        for (AccessibilityNodeInfo p = n; p != null; p = p.getParent()) {
            if (best == null && p.isClickable() && !startsCall(p)) best = p;
            AccessibilityNodeInfo up = p.getParent();
            if (up != null && isList(up)) return p;
        }
        return best != null ? best : n;
    }


    private static AccessibilityNodeInfo find(AccessibilityNodeInfo root, Predicate<AccessibilityNodeInfo> test) {
        List<AccessibilityNodeInfo> one = new ArrayList<>();
        walk(root, test, one, 1);
        return one.isEmpty() ? null : one.get(0);
    }

    private static void collect(AccessibilityNodeInfo root, Predicate<AccessibilityNodeInfo> test, List<AccessibilityNodeInfo> out) {
        walk(root, test, out, 200);
    }

    private static void walk(AccessibilityNodeInfo root, Predicate<AccessibilityNodeInfo> test, List<AccessibilityNodeInfo> out, int max) {
        if (root == null) return;
        ArrayDeque<AccessibilityNodeInfo> todo = new ArrayDeque<>();
        todo.add(root);
        int seen = 0;
        while (!todo.isEmpty() && seen < MAX_NODES && out.size() < max) {
            AccessibilityNodeInfo n = todo.poll();
            seen++;
            if (test.test(n)) out.add(n);
            for (int i = 0; i < n.getChildCount(); i++) {
                AccessibilityNodeInfo c = n.getChild(i);
                if (c != null) todo.add(c);
            }
        }
    }

    /**
     * What the screen shows, for Claude to fix the robot (Mon profil › Appels › « Copier le rapport »): each window's
     * app, then its elements (kind, id, what it can do). Words: in Google's app, the buttons' and tabs' (outside the
     * calls list), and in the list only words the robot looks for — any other text there (a name, a number) is its
     * length only; other apps' windows (the share sheet…): no words but « Pilotix ». Every digit is « # ».
     */
    private String dump() {
        StringBuilder b = new StringBuilder();
        int[] count = { 0 };
        for (AccessibilityNodeInfo r : rootsAll()) {
            boolean dialer = CallRobot.DIALER.contentEquals(pkg(r));
            b.append("== ").append(pkg(r)).append('\n');
            line(b, r, 0, dialer, false, count);
            if (b.length() > 9000) break;
        }
        String s = b.toString();
        return s.length() > 9000 ? s.substring(0, 9000) : s;
    }

    private static void line(StringBuilder b, AccessibilityNodeInfo n, int depth, boolean dialer, boolean inList, int[] count) {
        if (n == null || depth > 30 || b.length() > 9000 || ++count[0] > 1500) return;
        if (n.isVisibleToUser()) {
            for (int i = 0; i < depth; i++) b.append(' ');
            CharSequence cls = n.getClassName();
            String c = cls == null ? "?" : cls.toString();
            b.append(c.substring(c.lastIndexOf('.') + 1));
            String id = n.getViewIdResourceName();
            if (id != null) b.append(" #").append(id.substring(id.indexOf('/') + 1));
            String w = latin(words(n)).replaceAll("[0-9]", "#").replace('\n', ' ').trim();
            if (!w.isEmpty()) {
                boolean say = dialer ? (!inList || KNOWN.matcher(w).find()) : "Pilotix".equalsIgnoreCase(w);
                if (say) b.append(" \"").append(w.length() > 40 ? w.substring(0, 40) + "…" : w).append('"');
                else b.append(" (").append(w.length()).append(')');
            }
            if (n.isClickable()) b.append(" [tap]");
            if (n.isScrollable()) b.append(" [scroll]");
            for (AccessibilityNodeInfo.AccessibilityAction a : n.getActionList()) {
                if (a.getId() == AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND.getId()) b.append(" [expand]");
                else if (a.getId() == AccessibilityNodeInfo.AccessibilityAction.ACTION_COLLAPSE.getId()) b.append(" [collapse]");
                else if (a.getLabel() != null) {
                    String l = latin(a.getLabel().toString()).replaceAll("[0-9]", "#");
                    b.append(" [").append(dialer && (!inList || KNOWN.matcher(l).find()) ? l : "action").append(']');
                }
            }
            b.append('\n');
        }
        boolean list = inList || isList(n);
        for (int i = 0; i < n.getChildCount(); i++) line(b, n.getChild(i), depth + 1, dialer, list, count);
    }
}
