package com.pilotix.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.widget.Toast;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

/**
 * « Pilotix » in the share sheet, for the robot only (CallRobot): the recording Google's « Téléphone » shares is kept
 * in Pilotix's own space (files/callrobot/<the call's start>.<kind>), then Pilotix comes back in front. Its length must
 * be the call's (or it is not that call's recording: dropped). Refused: anything shared outside the robot's tap on
 * « Pilotix », a second file for the same job, a file that is not another app's content (file://, Pilotix's own), or
 * one sent by an app other than Google's « Téléphone » or Android's share sheet.
 */
public class RecordingShareActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final CallRobot.Job j = CallRobot.current();
        final Intent in = getIntent();
        final Uri uri = in == null ? null : stream(in);
        if (j == null || uri == null || !"chooser".equals(j.step) || !fromDialer(uri) || !j.claimed.compareAndSet(false, true)) {
            Toast.makeText(this, R.string.robot_only, Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        CallRobot.step(j, "receive");
        final String type = in.getType();
        new Thread(() -> {
            CallRobot.Result r = keep(j, uri, type);
            runOnUiThread(() -> {
                CallRobotService.back(this);
                CallRobot.end(j, r);
                finish();
            });
        }).start();
    }

    /** Another app's content (never a file path, never Pilotix's own files), sent by Google's app or the share sheet. */
    private boolean fromDialer(Uri uri) {
        if (!"content".equals(uri.getScheme())) return false;
        String auth = uri.getAuthority();
        if (auth == null || auth.startsWith(getPackageName())) return false;
        Uri ref = getReferrer();
        String from = ref == null ? null : ref.getHost();
        return from == null || from.equals(CallRobot.DIALER) || from.equals("android") || from.endsWith("intentresolver");
    }

    @SuppressWarnings("deprecation")
    private static Uri stream(Intent in) {
        if (!Intent.ACTION_SEND.equals(in.getAction())) return null;
        return Build.VERSION.SDK_INT >= 33 ? in.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : (Uri) in.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    /** The shared file into Pilotix's space, measured; dropped when it is not that call's (its length) or too big. */
    private CallRobot.Result keep(CallRobot.Job j, Uri uri, String type) {
        String ext = extOf(nameOf(uri), type);
        File dir = CallRobot.dir(this);
        File part = new File(dir, j.at + ".part");
        File done = new File(dir, j.at + "." + ext);
        long bytes = 0;
        try (InputStream src = getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(part)) {
            if (src == null) return CallRobot.Result.fail("receive", "unreadable");
            byte[] buf = new byte[65536];
            int k;
            while ((k = src.read(buf)) > 0) {
                bytes += k;
                if (bytes > CallRobot.MAX_BYTES) {
                    part.delete();
                    return CallRobot.Result.fail("receive", "too-big");
                }
                out.write(buf, 0, k);
            }
        } catch (Exception e) {
            part.delete();
            return CallRobot.Result.fail("receive", "copy");
        }
        if (bytes == 0) {
            part.delete();
            return CallRobot.Result.fail("receive", "empty");
        }
        long seconds = seconds(part);
        // the call's own recording is as long as the call: another length is another call's, never kept for this one
        if (seconds > 0 && Math.abs(seconds - j.seconds) > CallRobot.tolerance(j.seconds)) {
            part.delete();
            return CallRobot.Result.fail("receive", "length " + seconds + "/" + j.seconds);
        }
        // no length known: never a client call's (it can't be told from another call's); the test only measures
        if (seconds <= 0 && !j.test) {
            part.delete();
            return CallRobot.Result.fail("receive", "no-length");
        }
        if (done.exists()) done.delete();
        if (!part.renameTo(done)) {
            part.delete();
            return CallRobot.Result.fail("receive", "rename");
        }
        CallRobot.Result r = new CallRobot.Result();
        r.ok = true;
        r.file = done;
        r.bytes = bytes;
        r.seconds = seconds;
        r.ext = ext;
        return r;
    }

    private String nameOf(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (Exception ignored) {
            // no name: the kind comes from the type
        }
        return null;
    }

    /** m4a, wav, amr… from the name, else the type; the name itself is never kept (it may hold the number). */
    static String extOf(String name, String type) {
        if (name != null) {
            int dot = name.lastIndexOf('.');
            if (dot >= 0 && dot < name.length() - 1) {
                String e = name.substring(dot + 1).toLowerCase(Locale.ROOT);
                if (e.matches("[a-z0-9]{1,8}")) return e;
            }
        }
        String t = type == null ? "" : type.toLowerCase(Locale.ROOT);
        if (t.contains("wav")) return "wav";
        if (t.contains("amr")) return "amr";
        if (t.contains("mpeg") || t.contains("mp3")) return "mp3";
        if (t.contains("ogg")) return "ogg";
        if (t.contains("opus")) return "opus";
        if (t.contains("aac")) return "aac";
        if (t.contains("3gp")) return "3gp";
        return "m4a";
    }

    /** The file's length in seconds (0: unknown). */
    private static long seconds(File f) {
        MediaMetadataRetriever m = new MediaMetadataRetriever();
        try {
            m.setDataSource(f.getAbsolutePath());
            String ms = m.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return ms == null ? 0 : Math.round(Long.parseLong(ms) / 1000.0);
        } catch (Exception e) {
            return 0;
        } finally {
            try {
                m.release();
            } catch (Exception ignored) {
                // released already
            }
        }
    }
}
