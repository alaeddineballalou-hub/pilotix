package com.pilotix.app;

import android.util.Log;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSExport;
import com.getcapacitor.PluginHandle;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;

/**
 * Capacitor's bridge to the phone (window.Capacitor: the plugins, their calls and answers) in Pilotix's own pages.
 *
 * <p>Capacitor 8 puts it only in the app's start page (https://localhost); pilotix.online, where the pages are, never
 * got it, so they could not see the app's plugins (12 Dec 2026: the owner's phone, version 51, asked again and again for
 * the new app, and Mon profil › Appels said the app was too old). The app already lets these addresses talk to it
 * (window.androidBridge, capacitor.config.json › allowNavigation); this adds the script that uses it, at the start of
 * each of their pages. The website's own bridge (apps/web/src/lib/appBridge.ts) then does nothing.
 */
final class RemoteBridge {

    private static final String TAG = "PilotixBridge";

    /** The plugins named when Capacitor's own script can't be read (a later Capacitor that renamed its private method). */
    private static final String[] PLUGINS = {
        "App",
        "SplashScreen",
        "SystemBars",
        "CapacitorHttp",
        "CapacitorCookies",
        "WebView",
        "AppUpdate",
        "WaShare",
        "PilotixPush",
        "CallRec",
        "AppErrors"
    };

    private RemoteBridge() {}

    /** Adds the bridge to the pages of these addresses (scheme and host, like « https://pilotix.online »). */
    static void add(Bridge bridge, String... origins) {
        if (bridge == null || bridge.getWebView() == null) return;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            // an older WebView: Capacitor itself puts its script in every page of these addresses
            return;
        }
        String js = script(bridge);
        if (js == null) return;
        try {
            WebViewCompat.addDocumentStartJavaScript(bridge.getWebView(), js, new HashSet<>(Arrays.asList(origins)));
        } catch (RuntimeException e) {
            Log.w(TAG, "bridge not added to Pilotix's pages", e);
        }
    }

    /** The same script Capacitor puts in its start page; else one made here from Capacitor's public parts. */
    private static String script(Bridge bridge) {
        try {
            Method m = Bridge.class.getDeclaredMethod("getJSInjector");
            m.setAccessible(true);
            Object injector = m.invoke(bridge);
            if (injector != null) {
                Method s = injector.getClass().getDeclaredMethod("getScriptString");
                s.setAccessible(true);
                Object js = s.invoke(injector);
                if (js instanceof String && !((String) js).isEmpty()) return (String) js;
            }
        } catch (Exception | LinkageError e) {
            Log.w(TAG, "Capacitor's script not read: made here", e);
        }
        try {
            List<PluginHandle> plugins = new ArrayList<>();
            for (String id : PLUGINS) {
                PluginHandle p = bridge.getPlugin(id);
                if (p != null) plugins.add(p);
            }
            return (
                JSExport.getGlobalJS(bridge.getContext(), bridge.getConfig().isLoggingEnabled(), bridge.isDevMode()) +
                "\n\n" +
                JSExport.getBridgeJS(bridge.getContext()) +
                "\n\n" +
                JSExport.getPluginJS(plugins)
            );
        } catch (Exception | LinkageError e) {
            Log.w(TAG, "no bridge script", e);
            return null;
        }
    }
}
