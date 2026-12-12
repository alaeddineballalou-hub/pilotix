package com.pilotix.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.CallLog;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * The Pilotix robot's hands (CallRobot says what it is for). A job, on the main thread:
 *  1. list: Google's « Téléphone » opens on its calls list; the call's row (found by its number, else the newest one)
 *     is opened with its own « expand » action, else a tap on the row itself — never on a call button;
 *  2. share: « Partager » under that call's recording;
 *  3. chooser: « Pilotix » in the share sheet (scrolled down when it is further);
 *  4. receive: RecordingShareActivity keeps the file and brings Pilotix back.
 * Outside a job it reads nothing and watches Google's app only. A stopped job brings Pilotix back too, with what the
 * screen showed, every digit hidden (dump: for the Doctor, to fix the robot when Google changes its app).
 * Safety: a call screen showing up right after one of its taps is hung up at once (the robot never calls anyone).
 */
public class CallRobotService extends AccessibilityService {

    static volatile CallRobotService instance;

    private static final Pattern SHARE = Pattern.compile("(?i)(partager|share|مشاركة|compartir|teilen|condividi|paylaş)");
    private static final Pattern RECORDING = Pattern.compile("(?i)(enregistr|record|تسجيل|grabaci|aufnahme|registraz)");
    private static final Pattern PLAY = Pattern.compile("(?i)(lire|lecture|écouter|play|تشغيل|reproducir|wiedergabe)");
    private static final Pattern CONTACT = Pattern.compile("(?i)(contact|جهة)");
    /** an action named « call » (the row would call the client): only an action's name, or words that start with it */
    private static final Pattern CALL = Pattern.compile("(?iU)(appeler|rappeler|\\bcall\\b|اتصال|اتصل|llamar|anrufen)");
    private static final Pattern STARTS_CALL = Pattern.compile("(?iU)^\\s*(appeler|rappeler|call|اتصال|اتصل|llamar|anrufen)\\b");
    private static final Pattern END_CALL = Pattern.compile("(?i)(raccrocher|terminer l.appel|end call|hang up|إنهاء|colgar|auflegen)");
    private static final Pattern RECENTS = Pattern.compile("(?i)(récents|recents|historique|history|accueil|home|الأخيرة|السجل|recientes)");
    private static final Pattern EXPAND = Pattern.compile("(?i)(développer|afficher|détails|details|expand|more|plus|عرض|التفاصيل|توسيع)");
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
        if (now - j.started > CallRobot.JOB_MS || now - j.stepAt > CallRobot.STEP_MS) {
            fail(j, j.step, "time");
            return;
        }
        try {
            if (callStarted(j)) return;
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

    /** A call screen after one of the robot's taps: hung up at once, and the job stops (it must never call anyone). */
    private boolean callStarted(CallRobot.Job j) {
        if (j.tappedAt == 0 || SystemClock.uptimeMillis() - j.tappedAt > 6000) return false;
        for (AccessibilityNodeInfo r : roots(CallRobot.DIALER)) {
            AccessibilityNodeInfo end = find(r, n -> n.isVisibleToUser() && matches(n, END_CALL));
            if (end != null) {
                AccessibilityNodeInfo c = clickable(end);
                if (c != null) c.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                fail(j, j.step, "call-started");
                return true;
            }
        }
        return false;
    }

    private void list(CallRobot.Job j) {
        List<AccessibilityNodeInfo> rs = roots(CallRobot.DIALER);
        if (rs.isEmpty()) return;
        // the row may be open already (the agent looked at it): its recording's « Partager »
        if (bestShare(rs) != null) {
            CallRobot.step(j, "share");
            share(j);
            return;
        }
        AccessibilityNodeInfo row = row(rs, j);
        if (row == null) {
            // the app opened on another tab: its calls list (« Récents », « Accueil »…)
            if (SystemClock.uptimeMillis() - j.stepAt > 1500) {
                for (AccessibilityNodeInfo r : rs) {
                    AccessibilityNodeInfo tab = find(r, n -> n.isVisibleToUser() && matches(n, RECENTS) && clickable(n) != null && !startsCall(n));
                    if (tab != null) {
                        tap(j, tab);
                        return;
                    }
                }
            }
            return;
        }
        if (openRow(j, row)) CallRobot.step(j, "share");
    }

    /** The call's row: by its number's last digits, else the list's first row (the newest call). */
    private AccessibilityNodeInfo row(List<AccessibilityNodeInfo> rs, CallRobot.Job j) {
        final String want = CallRobot.last8(j.digits);
        if (want != null) {
            for (AccessibilityNodeInfo r : rs) {
                AccessibilityNodeInfo hit = find(r, n -> n.isVisibleToUser() && endsWith(digitsOf(n), want));
                if (hit != null) {
                    j.byDigits = true;
                    return rowOf(hit);
                }
            }
        }
        for (AccessibilityNodeInfo r : rs) {
            AccessibilityNodeInfo list = biggestList(r);
            if (list == null) continue;
            for (int i = 0; i < list.getChildCount(); i++) {
                AccessibilityNodeInfo c = list.getChild(i);
                if (c == null || !c.isVisibleToUser() || heading(c) || !hasWords(c)) continue;
                if (c.isClickable() || clickableInside(c) != null || has(c, AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND.getId())) return c;
            }
        }
        return null;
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
        AccessibilityNodeInfo s = bestShare(roots(CallRobot.DIALER));
        if (s == null) return; // the row is opening: until the step's time
        if (tap(j, s)) CallRobot.step(j, "chooser");
    }

    /** « Partager » of the recording: next to « record »/a play button, never a contact's. */
    private AccessibilityNodeInfo bestShare(List<AccessibilityNodeInfo> rs) {
        AccessibilityNodeInfo best = null;
        int bestScore = Integer.MIN_VALUE;
        for (AccessibilityNodeInfo r : rs) {
            List<AccessibilityNodeInfo> all = new ArrayList<>();
            collect(r, n -> n.isVisibleToUser() && n.isEnabled() && matches(n, SHARE) && !matches(n, CONTACT), all);
            for (AccessibilityNodeInfo n : all) {
                int score = 0;
                if (matches(n, RECORDING)) score += 10;
                AccessibilityNodeInfo p = n.getParent();
                for (int up = 0; p != null && up < 3; up++, p = p.getParent()) {
                    if (find(p, x -> matches(x, RECORDING)) != null) {
                        score += 6 - up;
                        break;
                    }
                }
                AccessibilityNodeInfo parent = n.getParent();
                if (parent != null && find(parent, x -> matches(x, PLAY)) != null) score += 4;
                if (score > bestScore) {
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
            if (CallRobot.DIALER.contentEquals(pkg(r))) continue;
            AccessibilityNodeInfo p = find(r, n -> n.isVisibleToUser() && "Pilotix".equalsIgnoreCase(words(n).trim()));
            if (p != null) {
                if (tap(j, p)) CallRobot.step(j, "receive");
                return;
            }
        }
        // not seen yet: further down the sheet (a few times, a moment apart)
        if (j.scrolls < 5 && SystemClock.uptimeMillis() - j.stepAt > 1200L * (j.scrolls + 1)) {
            for (AccessibilityNodeInfo r : rs) {
                if (CallRobot.DIALER.contentEquals(pkg(r))) continue;
                AccessibilityNodeInfo sc = find(r, n -> n.isScrollable() && n.isVisibleToUser());
                if (sc != null) {
                    sc.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                    j.scrolls++;
                    return;
                }
            }
        }
    }

    /** The job stops: what the screen shows (digits hidden), Pilotix back in front, the caller told. */
    void fail(CallRobot.Job j, String step, String reason) {
        CallRobot.Result r = CallRobot.Result.fail(step, reason);
        try {
            r.dump = dump();
        } catch (RuntimeException ignored) {
            r.dump = null;
        }
        back(this);
        quiet();
        CallRobot.end(j, r);
    }

    /** Pilotix in front again (its page as it was). */
    static void back(android.content.Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        try {
            c.startActivity(i);
        } catch (RuntimeException ignored) {
            // the agent is elsewhere: Pilotix stays where it is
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

    static String latin(String s) {
        StringBuilder b = new StringBuilder(s.length());
        for (char ch : s.toCharArray()) {
            if (ch >= '\u0660' && ch <= '\u0669') b.append((char) ('0' + ch - '\u0660'));
            else if (ch >= '\u06F0' && ch <= '\u06F9') b.append((char) ('0' + ch - '\u06F0'));
            else b.append(ch);
        }
        return b.toString();
    }

    private static boolean endsWith(String digits, String want) {
        if (digits.length() < want.length()) return false;
        // « 0555 12 34 56 » or a longer text with the number at its end or alone
        return digits.endsWith(want) || digits.contains(want) && digits.length() <= 14;
    }

    private static boolean hasWords(AccessibilityNodeInfo n) {
        return find(n, x -> words(x).trim().length() > 0) != null;
    }

    private static boolean heading(AccessibilityNodeInfo n) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && n.isHeading();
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

    /** The list with the most rows on the screen (the calls). */
    private static AccessibilityNodeInfo biggestList(AccessibilityNodeInfo root) {
        List<AccessibilityNodeInfo> lists = new ArrayList<>();
        collect(root, CallRobotService::isList, lists);
        AccessibilityNodeInfo best = null;
        for (AccessibilityNodeInfo l : lists) if (best == null || l.getChildCount() > best.getChildCount()) best = l;
        return best;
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
        List<AccessibilityNodeInfo> todo = new ArrayList<>();
        todo.add(root);
        int seen = 0;
        while (!todo.isEmpty() && seen < MAX_NODES && out.size() < max) {
            AccessibilityNodeInfo n = todo.remove(0);
            seen++;
            if (n == null) continue;
            if (test.test(n)) out.add(n);
            for (int i = 0; i < n.getChildCount(); i++) todo.add(n.getChild(i));
        }
    }

    /**
     * What the screen shows, for the Doctor: each window's app, then its elements (kind, id, words, what it can do), every
     * digit as « # » (no number, no time leaves the phone), 40 letters at most each, 9 000 letters in all.
     */
    private String dump() {
        StringBuilder b = new StringBuilder();
        for (AccessibilityNodeInfo r : rootsAll()) {
            b.append("== ").append(pkg(r)).append('\n');
            line(b, r, 0);
            if (b.length() > 9000) break;
        }
        String s = b.toString();
        return s.length() > 9000 ? s.substring(0, 9000) : s;
    }

    private static void line(StringBuilder b, AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 30 || b.length() > 9000) return;
        if (n.isVisibleToUser()) {
            for (int i = 0; i < depth; i++) b.append(' ');
            CharSequence cls = n.getClassName();
            String c = cls == null ? "?" : cls.toString();
            b.append(c.substring(c.lastIndexOf('.') + 1));
            String id = n.getViewIdResourceName();
            if (id != null) b.append(" #").append(id.substring(id.indexOf('/') + 1));
            String w = latin(words(n)).replaceAll("[0-9]", "#").replace('\n', ' ');
            if (!w.isEmpty()) b.append(" \"").append(w.length() > 40 ? w.substring(0, 40) + "…" : w).append('"');
            if (n.isClickable()) b.append(" [tap]");
            if (n.isScrollable()) b.append(" [scroll]");
            for (AccessibilityNodeInfo.AccessibilityAction a : n.getActionList()) {
                if (a.getId() == AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND.getId()) b.append(" [expand]");
                else if (a.getLabel() != null) b.append(" [").append(latin(a.getLabel().toString()).replaceAll("[0-9]", "#")).append(']');
            }
            b.append('\n');
        }
        for (int i = 0; i < n.getChildCount(); i++) line(b, n.getChild(i), depth + 1);
    }
}
