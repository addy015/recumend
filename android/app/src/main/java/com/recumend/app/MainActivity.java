package com.recumend.app;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String JS_BRIDGE_NAME = "RecumendShareBridge";
    private static final int MAX_SUBJECT_CHARS = 512;
    private static final int MAX_TEXT_CHARS = 4096;
    private String pendingShareJson = null;
    private boolean webAppReady = false;
    private boolean shareHooksRegistered = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        registerShareHooks();
        handleSendIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleSendIntent(intent);
    }

    @Override
    public void onDestroy() {
        pendingShareJson = null;
        webAppReady = false;
        super.onDestroy();
    }

    private void registerShareHooks() {
        if (shareHooksRegistered || this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }
        shareHooksRegistered = true;

        WebView webView = this.bridge.getWebView();
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void markReady() {
                runOnUiThread(() -> {
                    webAppReady = true;
                    flushPendingShare(true);
                });
            }
        }, JS_BRIDGE_NAME);

        // Fallback for cold-start remote page loads where JS interface timing can lag
        this.bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                webAppReady = false;
            }

            @Override
            public void onPageLoaded(WebView view) {
                if (pendingShareJson != null) {
                    flushPendingShare(false);
                }
            }
        });
    }

    private void handleSendIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String action = intent.getAction();
        String type = intent.getType();
        if (!Intent.ACTION_SEND.equals(action) || type == null) {
            return;
        }
        if (!type.toLowerCase(Locale.ROOT).startsWith("text/plain")) {
            return;
        }

        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (subject == null || subject.trim().isEmpty()) {
            CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
            if (titleExtra != null) {
                subject = titleExtra.toString();
            }
        }

        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null || text.trim().isEmpty()) {
            ClipData clipData = intent.getClipData();
            if (clipData != null && clipData.getItemCount() > 0) {
                CharSequence clipText = clipData.getItemAt(0).getText();
                if (clipText != null) {
                    text = clipText.toString();
                }
            }
        }

        // Clear intent action/extras so config changes or relaunches never replay this share
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_SUBJECT);
        intent.removeExtra(Intent.EXTRA_TITLE);
        intent.removeExtra(Intent.EXTRA_TEXT);
        intent.setClipData(null);

        if ((subject == null || subject.trim().isEmpty()) && (text == null || text.trim().isEmpty())) {
            return;
        }

        String safeSubject = subject != null ? subject.trim() : "";
        if (safeSubject.length() > MAX_SUBJECT_CHARS) {
            safeSubject = safeSubject.substring(0, MAX_SUBJECT_CHARS);
        }
        String safeText = text != null ? text.trim() : "";
        if (safeText.length() > MAX_TEXT_CHARS) {
            safeText = safeText.substring(0, MAX_TEXT_CHARS);
        }

        try {
            JSONObject payload = new JSONObject();
            payload.put("subject", safeSubject);
            payload.put("text", safeText);
            pendingShareJson = escapeForInlineJs(payload.toString());
        } catch (JSONException ignored) {
            return;
        }

        if (webAppReady) {
            flushPendingShare(true);
        }
    }

    private static String escapeForInlineJs(String json) {
        return json
                .replace("</", "<\\/")
                .replace("\u2028", "\\u2028")
                .replace("\u2029", "\\u2029");
    }

    private boolean isTrustedOrigin(WebView webView) {
        if (this.bridge == null || webView == null) {
            return false;
        }
        String currentUrl = webView.getUrl();
        if (currentUrl == null || currentUrl.isEmpty()) {
            return false;
        }
        String serverUrl = this.bridge.getServerUrl();
        if (serverUrl == null || serverUrl.isEmpty()) {
            // Bundled local WebView mode
            return currentUrl.startsWith("https://localhost") || currentUrl.startsWith("capacitor://localhost");
        }
        Uri current = Uri.parse(currentUrl);
        Uri server = Uri.parse(serverUrl);
        return equalsIgnoreCase(current.getScheme(), server.getScheme())
                && equalsIgnoreCase(current.getHost(), server.getHost())
                && effectivePort(current) == effectivePort(server);
    }

    private static int effectivePort(Uri uri) {
        int port = uri.getPort();
        if (port != -1) {
            return port;
        }
        String scheme = uri.getScheme();
        if ("https".equalsIgnoreCase(scheme)) return 443;
        if ("http".equalsIgnoreCase(scheme)) return 80;
        return -1;
    }

    private static boolean equalsIgnoreCase(String a, String b) {
        return a != null && b != null && a.equalsIgnoreCase(b);
    }

    private void flushPendingShare(boolean isReactReady) {
        if (isFinishing() || isDestroyed() || pendingShareJson == null || this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }
        WebView webView = this.bridge.getWebView();
        if (!isTrustedOrigin(webView)) {
            return;
        }

        final String payload = pendingShareJson;
        pendingShareJson = null;

        // When React is not confirmed ready yet (onPageLoaded fallback), leave global set
        // so App.jsx drains it on mount even if dispatchEvent fired before listener attached.
        final String js = isReactReady
                ? "(function(data){"
                        + "window.__RECUMEND_PENDING_SHARE__ = null;"
                        + "if(window && typeof window.dispatchEvent === 'function'){"
                        + "window.dispatchEvent(new CustomEvent('recumend:incoming-share', { detail: data }));"
                        + "}"
                        + "})(" + payload + ");"
                : "(function(data){"
                        + "window.__RECUMEND_PENDING_SHARE__ = data;"
                        + "if(window && typeof window.dispatchEvent === 'function'){"
                        + "window.dispatchEvent(new CustomEvent('recumend:incoming-share', { detail: data }));"
                        + "}"
                        + "})(" + payload + ");";

        webView.evaluateJavascript(js, null);
    }
}
