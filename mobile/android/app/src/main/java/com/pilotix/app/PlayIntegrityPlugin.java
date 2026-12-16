package com.pilotix.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.core.integrity.IntegrityManager;
import com.google.android.play.core.integrity.IntegrityManagerFactory;
import com.google.android.play.core.integrity.IntegrityServiceException;
import com.google.android.play.core.integrity.IntegrityTokenRequest;
import java.util.regex.Pattern;

/**
 * P1-07c2b (D37 A): the app proves to Pilotix's server that a login comes from the real Pilotix app on a real phone
 * (website: lib/appProof; server: core appintegrity.ts, server integrity.ts). Before a login the page asks the server
 * for a one-time number (a nonce) and gives it to proof(); the app asks Google Play for a token that carries that very
 * number (a « classic » Play Integrity request) and hands the token back to the page, which sends it with the login.
 * The app never reads or keeps the token: only the server has Google read it. No Play Store, an old one, no network,
 * a bad nonce: the page gets an error and the login goes without a proof, as before (the server decides what it gets).
 */
@CapacitorPlugin(name = "PlayIntegrity")
public class PlayIntegrityPlugin extends Plugin {

    /** Google asks for web-safe base64 without wrapping, 16 to 500 characters (the server's makeNonce gives that). */
    static final Pattern NONCE = Pattern.compile("^[A-Za-z0-9_-]{16,500}$");

    /** The page's probe (lib/appBridge): this app can make a proof. */
    @PluginMethod
    public void ready(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ready", true);
        call.resolve(r);
    }

    /** Google's token for the server's nonce: { token }. */
    @PluginMethod
    public void proof(PluginCall call) {
        String nonce = call.getString("nonce");
        if (nonce == null || !NONCE.matcher(nonce).matches()) {
            call.reject("bad nonce", "BAD_NONCE");
            return;
        }
        IntegrityTokenRequest.Builder ask = IntegrityTokenRequest.builder().setNonce(nonce);
        long project = cloudProject();
        if (project > 0) ask.setCloudProjectNumber(project);
        IntegrityManager google;
        try {
            google = IntegrityManagerFactory.create(getContext().getApplicationContext());
        } catch (RuntimeException e) {
            call.reject("no Play Integrity on this phone", "UNAVAILABLE");
            return;
        }
        google
            .requestIntegrityToken(ask.build())
            .addOnSuccessListener(res -> {
                String token = res.token();
                if (token == null || token.isEmpty()) {
                    call.reject("no token", "NO_TOKEN");
                    return;
                }
                JSObject r = new JSObject();
                r.put("token", token);
                call.resolve(r);
            })
            .addOnFailureListener(e -> {
                // only Google's error number goes back to the page, never the token or the nonce
                String code = e instanceof IntegrityServiceException ? "PLAY_" + ((IntegrityServiceException) e).getErrorCode() : "FAILED";
                call.reject("Play Integrity refused", code);
            });
    }

    /**
     * The Google Cloud project of the app's Firebase key (google-services.json › project_number, which the
     * google-services plugin writes as the resource gcm_defaultSenderId): the project the server's service account
     * reads tokens with. Linked in the Play Console it is not needed, but it is the same one. 0 when it is missing.
     */
    private long cloudProject() {
        try {
            int id = getContext().getResources().getIdentifier("gcm_defaultSenderId", "string", getContext().getPackageName());
            return id == 0 ? 0 : Long.parseLong(getContext().getString(id).trim());
        } catch (RuntimeException e) {
            return 0;
        }
    }
}
