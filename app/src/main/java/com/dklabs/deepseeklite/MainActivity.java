package com.dklabs.deepseeklite;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Bundled assets on a private HTTPS origin; API traffic goes directly to DeepSeek. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    private static final String KEY_ALIAS = "jianliao-api-key-v1";
    private static final String PREF_THEME = "theme-preference";
    private static final String PREF_THEME_BG = "theme-bg-color";
    private static final String PREF_THEME_BG_DARK = "theme-bg-dark";
    private static final String PREF_NOTIF_REQUESTED = "notif-permission-requested";
    private static final String ARTIFACT_SANDBOX_CSP =
            "default-src 'unsafe-inline' 'unsafe-eval' data: blob:; "
                    + "img-src data: blob: https:; "
                    + "style-src 'unsafe-inline' data: blob:; "
                    + "script-src 'unsafe-inline' 'unsafe-eval' data: blob:; "
                    + "connect-src 'none'; "
                    + "frame-src 'none'; "
                    + "object-src 'none'";
    private static final Pattern HEX_COLOR_PATTERN = Pattern.compile("^#[0-9a-fA-F]{6}$");
    private static final int LIGHT_BG = 0xFFFFFFFF;
    private static final int DARK_BG = 0xFF19191B;
    private static final int AUDIO_PERMISSION = 43;
    private static final int NOTIFICATION_PERMISSION = 48;
    private static final long EXIT_BACK_INTERVAL_MS = 2000L;

    private WebView web;
    private PermissionRequest microphoneRequest;
    private SharedPreferences preferences;
    private AppUpdater updater;
    private NativeAudioRecorder audioRecorder;
    private FileBridgeHelper fileBridge;

    private volatile boolean appInBackground;
    private volatile int activeStreamsCount;
    private volatile String activeStreamTitle = "";
    private volatile boolean readAloudActive;
    private volatile boolean trustedPageLoaded;
    private String pendingOpenSessionId;
    private long lastBackPressMs;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        preferences = getSharedPreferences("private-settings", MODE_PRIVATE);
        updater = new AppUpdater(this, state);
        fileBridge = new FileBridgeHelper(this, () -> web, this::dispatchJsEvent);
        audioRecorder = new NativeAudioRecorder(this, event -> dispatchJsEvent("jianliao-recorder", event));
        boolean initialDark = isDarkForPreference(preferences.getString(PREF_THEME, "system"), getResources().getConfiguration());
        applySystemTheme(initialDark, savedThemeBgForPolarity(initialDark));
        handleOpenSessionIntent(getIntent());
        initWebView();
    }

    private void initWebView() {
        destroyWebView(web);
        trustedPageLoaded = false;
        WebView next = new WebView(this);
        boolean initialDark = isDarkForPreference(
                preferences.getString(PREF_THEME, "system"), getResources().getConfiguration());
        Integer savedBg = savedThemeBgForPolarity(initialDark);
        next.setBackgroundColor(savedBg != null ? savedBg : (initialDark ? DARK_BG : LIGHT_BG));
        WebSettings settings = next.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        next.addJavascriptInterface(new DeviceBridge(), "AndroidBridge");
        next.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                trustedPageLoaded = isTrustedAppUrl(url);
            }

            @Override public void onPageFinished(WebView view, String url) {
                boolean trusted = isTrustedAppUrl(url);
                trustedPageLoaded = trusted;
                if (trusted) {
                    updater.onPageReady();
                    flushPendingOpenSession();
                }
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (request.isForMainFrame()) {
                    trustedPageLoaded = isTrustedAppUrl(uri);
                }
                if (!HOST.equals(uri.getHost())) return null;
                String path = uri.getPath();
                if (path == null || path.contains("..") || path.indexOf(92) >= 0) return empty(403);
                if (path.equals("/")) path = "/index.html";
                try {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("X-Content-Type-Options", "nosniff");
                    headers.put("Cache-Control", "no-cache");
                    if ("/artifact-sandbox.html".equals(path)) {
                        headers.put("Content-Security-Policy", ARTIFACT_SANDBOX_CSP);
                    } else {
                        headers.put("Content-Security-Policy", "frame-src 'self' data: blob:; object-src 'none'");
                    }
                    return new WebResourceResponse(mimeFor(path), "UTF-8", 200, "OK", headers, getAssets().open(path.substring(1)));
                } catch (IOException error) { return empty(404); }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (HOST.equals(uri.getHost()) && "https".equals(uri.getScheme())) {
                    if (request.isForMainFrame()) {
                        trustedPageLoaded = isTrustedAppUrl(uri);
                    }
                    return false;
                }
                if (request.isForMainFrame()) {
                    if (request.hasGesture()) openExternal(uri);
                }
                return true;
            }

            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view != web) return true;
                trustedPageLoaded = false;
                activeStreamsCount = 0;
                readAloudActive = false;
                ChatKeepAliveService.stopKeepAlive(MainActivity.this);
                if (audioRecorder != null) audioRecorder.cancelActive();
                if (fileBridge != null) fileBridge.cleanupTransientState();
                if (microphoneRequest != null) {
                    microphoneRequest.deny();
                    microphoneRequest = null;
                }
                destroyWebView(view);
                if (!isDestroyed() && !isFinishing()) {
                    initWebView();
                    toastShort("页面渲染已自动恢复");
                }
                return true;
            }
        });
        next.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return fileBridge.onShowFileChooser(callback, params);
            }

            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (!ORIGIN.equals(request.getOrigin().toString().replaceAll("/$", "")) ||
                            !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                        request.deny(); return;
                    }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        if (microphoneRequest != null) microphoneRequest.deny();
                        microphoneRequest = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, AUDIO_PERMISSION);
                    }
                });
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (microphoneRequest == request) microphoneRequest = null;
            }

            @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, android.os.Message result) {
                if (!gesture) return false;
                WebView popup = new WebView(MainActivity.this);
                popup.setWebViewClient(new WebViewClient() {
                    @Override public boolean shouldOverrideUrlLoading(WebView child, WebResourceRequest request) {
                        openExternal(request.getUrl()); child.destroy(); return true;
                    }
                });
                ((WebView.WebViewTransport) result.obj).setWebView(popup);
                result.sendToTarget(); return true;
            }
        });
        web = next;
        setContentView(web);
        web.loadUrl(ORIGIN + "/index.html");
    }

    private void destroyWebView(WebView target) {
        if (target == null) return;
        if (target.getParent() instanceof ViewGroup) {
            ((ViewGroup) target.getParent()).removeView(target);
        }
        target.removeJavascriptInterface("AndroidBridge");
        target.destroy();
        if (web == target) web = null;
    }

    @Override public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (preferences != null) {
            boolean dark = isDarkForPreference(preferences.getString(PREF_THEME, "system"), newConfig);
            applySystemTheme(dark, savedThemeBgForPolarity(dark));
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleOpenSessionIntent(intent);
    }

    private void handleOpenSessionIntent(Intent intent) {
        if (intent == null) return;
        String sessionId = intent.getStringExtra(ChatKeepAliveService.EXTRA_SESSION_ID);
        if (sessionId == null || sessionId.trim().isEmpty()) return;
        intent.removeExtra(ChatKeepAliveService.EXTRA_SESSION_ID);
        if (trustedPageLoaded && web != null) {
            dispatchOpenSession(sessionId);
        } else {
            pendingOpenSessionId = sessionId;
        }
    }

    private void flushPendingOpenSession() {
        String sessionId = pendingOpenSessionId;
        if (sessionId == null || sessionId.isEmpty()) return;
        pendingOpenSessionId = null;
        dispatchOpenSession(sessionId);
    }

    private void dispatchOpenSession(String sessionId) {
        JSONObject detail = new JSONObject();
        try {
            detail.put("sessionId", sessionId);
        } catch (Exception ignored) { return; }
        dispatchJsEvent("quovia-open-session", detail);
    }

    private void dispatchJsEvent(String eventName, JSONObject detail) {
        runOnUiThread(() -> {
            if (!isAppPage() || web == null || detail == null) return;
            String payload = detail.toString()
                    .replace("\u2028", "\\u2028")
                    .replace("\u2029", "\\u2029");
            web.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent(" + JSONObject.quote(eventName) + ",{detail:" + payload + "}))",
                    null
            );
        });
    }

    private void syncKeepAliveService() {
        if (isDestroyed() || isFinishing()) return;
        int count = activeStreamsCount;
        boolean speaking = readAloudActive;
        if (count > 0 || speaking) {
            String title = count > 0 ? activeStreamTitle : "Quovia 语音朗读";
            ChatKeepAliveService.startKeepAlive(this, count, title);
        } else {
            ChatKeepAliveService.stopKeepAlive(this);
        }
    }

    private void maybeRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (appInBackground || isDestroyed() || isFinishing()) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        if (preferences.getBoolean(PREF_NOTIF_REQUESTED, false)) return;
        preferences.edit().putBoolean(PREF_NOTIF_REQUESTED, true).apply();
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION);
    }

    private WebResourceResponse empty(int code) {
        return new WebResourceResponse("text/plain", "UTF-8", code, "Unavailable", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private String mimeFor(String path) {
        if (path.endsWith(".js")) return "application/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".txt") || path.endsWith("LICENSE")) return "text/plain";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".woff")) return "font/woff";
        if (path.endsWith(".ttf")) return "font/ttf";
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(path));
        return type == null ? "application/octet-stream" : type;
    }

    private void openExternal(Uri uri) {
        if (HOST.equals(uri.getHost())) {
            String path = uri.getPath();
            if (!"/LICENSE".equals(path) && !"/THIRD_PARTY_NOTICES.txt".equals(path)) return;
            try (InputStream in = getAssets().open(path.substring(1))) {
                java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[4096]; int count;
                while ((count = in.read(buffer)) != -1) bytes.write(buffer, 0, count);
                android.widget.TextView text = new android.widget.TextView(this);
                text.setText(bytes.toString("UTF-8")); text.setTextSize(12); text.setTextIsSelectable(true);
                text.setPadding(32, 16, 32, 16);
                android.widget.ScrollView scroll = new android.widget.ScrollView(this); scroll.addView(text);
                new android.app.AlertDialog.Builder(this).setTitle("开源许可").setView(scroll).setPositiveButton("关闭", null).show();
            } catch (IOException error) { toast("无法读取许可文件"); }
            return;
        }
        if (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { toast("未找到浏览器"); }
    }

    private boolean isDarkForPreference(String preference, Configuration config) {
        if ("dark".equals(preference)) return true;
        if ("light".equals(preference)) return false;
        return (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private Integer savedThemeBgForPolarity(boolean dark) {
        if (preferences == null || !preferences.contains(PREF_THEME_BG) || !preferences.contains(PREF_THEME_BG_DARK)) {
            return null;
        }
        if (preferences.getBoolean(PREF_THEME_BG_DARK, !dark) != dark) {
            return null;
        }
        return preferences.getInt(PREF_THEME_BG, dark ? DARK_BG : LIGHT_BG);
    }

    private void applySystemTheme(boolean dark, Integer customBg) {
        int bg = customBg != null ? customBg : (dark ? DARK_BG : LIGHT_BG);
        getWindow().setBackgroundDrawable(new ColorDrawable(bg));
        getWindow().setStatusBarColor(bg);
        getWindow().setNavigationBarColor(bg);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
        }
        if (web != null) {
            web.setBackgroundColor(bg);
        }
    }

    private void toast(String message) { runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show()); }
    private void toastShort(String message) { runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_SHORT).show()); }

    private static boolean isTrustedAppUrl(String url) {
        if (url == null) return false;
        return isTrustedAppUrl(Uri.parse(url));
    }

    private static boolean isTrustedAppUrl(Uri uri) {
        if (uri == null) return false;
        if (!"https".equals(uri.getScheme()) || !HOST.equals(uri.getHost())) return false;
        String path = uri.getPath();
        return "/index.html".equals(path) || "/".equals(path);
    }

    private boolean isAppPage() {
        if (isDestroyed() || web == null || web.getUrl() == null) return false;
        return isTrustedAppUrl(web.getUrl());
    }

    private SecretKey deviceKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (!store.containsAlias(KEY_ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(KEY_ALIAS, null);
    }

    public class DeviceBridge {
        @JavascriptInterface public void checkForUpdate() {
            if (!trustedPageLoaded) return;
            runOnUiThread(() -> updater.check(true));
        }

        @JavascriptInterface public void startNativeRecording(String id) {
            if (!trustedPageLoaded) return;
            runOnUiThread(() -> { if (isAppPage() && !isFinishing()) audioRecorder.start(id); });
        }

        @JavascriptInterface public void stopNativeRecording(String id) {
            if (!trustedPageLoaded) return;
            runOnUiThread(() -> audioRecorder.stop(id));
        }

        @JavascriptInterface public void cancelNativeRecording(String id) {
            if (!trustedPageLoaded) return;
            runOnUiThread(() -> audioRecorder.cancel(id));
        }

        @JavascriptInterface public String getAppVersion() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface public boolean isUpdateConfigured() { return !BuildConfig.UPDATE_MANIFEST_URL.isEmpty(); }

        @JavascriptInterface public synchronized String getApiKey() {
            if (!trustedPageLoaded) return "";
            String saved = preferences.getString("api-key", null);
            if (saved == null) return "";
            try {
                String[] parts = saved.split(":");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, deviceKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
            } catch (Exception error) { toast("无法读取已保存的 API Key，请重新配置"); return ""; }
        }

        @JavascriptInterface public synchronized boolean setApiKey(String key) {
            if (!trustedPageLoaded) return false;
            try {
                if (key == null || key.trim().isEmpty()) return preferences.edit().remove("api-key").commit();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, deviceKey());
                byte[] encrypted = cipher.doFinal(key.trim().getBytes(StandardCharsets.UTF_8));
                return preferences.edit().putString("api-key", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(encrypted, Base64.NO_WRAP)).commit();
            } catch (Exception error) { return false; }
        }

        @JavascriptInterface public void syncTheme(String preference, boolean dark) {
            if (!trustedPageLoaded) return;
            String normalized = "light".equals(preference) || "dark".equals(preference) ? preference : "system";
            preferences.edit().putString(PREF_THEME, normalized).apply();
            runOnUiThread(() -> {
                if (!isDestroyed()) applySystemTheme(dark, savedThemeBgForPolarity(dark));
            });
        }

        @JavascriptInterface public void syncThemeColor(String preference, boolean dark, String bgHex) {
            if (!trustedPageLoaded) return;
            String normalized = "light".equals(preference) || "dark".equals(preference) ? preference : "system";
            Integer parsedBg = null;
            if (bgHex != null && HEX_COLOR_PATTERN.matcher(bgHex).matches()) {
                try {
                    parsedBg = Color.parseColor(bgHex);
                } catch (IllegalArgumentException ignored) {
                    parsedBg = null;
                }
            }
            SharedPreferences.Editor editor = preferences.edit().putString(PREF_THEME, normalized);
            if (parsedBg != null) {
                editor.putInt(PREF_THEME_BG, parsedBg).putBoolean(PREF_THEME_BG_DARK, dark);
            }
            editor.apply();
            final Integer customBg = parsedBg;
            runOnUiThread(() -> {
                if (!isDestroyed()) applySystemTheme(dark, customBg);
            });
        }

        @JavascriptInterface public void saveDownload(String name, String base64) {
            if (!trustedPageLoaded) return;
            fileBridge.saveDownload(name, base64);
        }

        @JavascriptInterface public boolean exportBegin(String id, String name, String mimeType) {
            if (!trustedPageLoaded) return false;
            return fileBridge.exportBegin(id, name, mimeType);
        }

        @JavascriptInterface public boolean exportChunk(String id, String base64Chunk) {
            if (!trustedPageLoaded) return false;
            return fileBridge.exportChunk(id, base64Chunk);
        }

        @JavascriptInterface public void exportFinish(String id, String action) {
            if (!trustedPageLoaded) return;
            fileBridge.exportFinish(id, action);
        }

        @JavascriptInterface public void exportCancel(String id) {
            if (!trustedPageLoaded) return;
            fileBridge.exportCancel(id);
        }

        @JavascriptInterface public void renderPdfPage(String id, int pageIndex, int maxWidth) {
            if (!trustedPageLoaded) return;
            fileBridge.renderPdfPage(id, pageIndex, maxWidth);
        }

        @JavascriptInterface public void closePdf(String id) {
            if (!trustedPageLoaded) return;
            fileBridge.closePdf(id);
        }

        @JavascriptInterface public void printCurrentChat(String title) {
            if (!trustedPageLoaded) return;
            fileBridge.printCurrentChat(title);
        }

        @JavascriptInterface public void setNextFilePickerMode(String mode) {
            if (!trustedPageLoaded) return;
            fileBridge.setNextFilePickerMode(mode);
        }

        @JavascriptInterface public String getClipboardImage() {
            if (!trustedPageLoaded) return "";
            return fileBridge.getClipboardImage();
        }

        @JavascriptInterface public void hapticFeedback(String kind) {
            if (!trustedPageLoaded) return;
            fileBridge.hapticFeedback(kind);
        }

        @JavascriptInterface public void setActiveStreams(int count, String title) {
            if (!trustedPageLoaded) return;
            int safeCount = Math.max(0, count);
            activeStreamsCount = safeCount;
            activeStreamTitle = title == null ? "" : title;
            runOnUiThread(() -> {
                if (safeCount > 0) maybeRequestNotificationPermission();
                syncKeepAliveService();
            });
        }

        @JavascriptInterface public void setReadAloudActive(boolean active) {
            if (!trustedPageLoaded) return;
            readAloudActive = active;
            runOnUiThread(MainActivity.this::syncKeepAliveService);
        }

        @JavascriptInterface public void notifyReplyComplete(String sessionId, String title, String preview) {
            if (!trustedPageLoaded || !appInBackground) return;
            ChatKeepAliveService.notifyReplyComplete(MainActivity.this, sessionId, title, preview);
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(code, permissions, grants);
        if (code == AUDIO_PERMISSION && microphoneRequest != null) {
            if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) microphoneRequest.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else microphoneRequest.deny();
            microphoneRequest = null;
        }
        if (code == NativeAudioRecorder.PERMISSION) {
            audioRecorder.onPermissionResult(grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED);
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == AppUpdater.INSTALL_PERMISSION) {
            updater.onPermissionResult();
            return;
        }
        fileBridge.onActivityResult(code, result, data);
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (web == null || !trustedPageLoaded) {
            handleExitBackPress();
            return;
        }
        web.evaluateJavascript("window.handleAndroidBack ? window.handleAndroidBack() : false", result -> {
            if ("true".equals(result)) {
                lastBackPressMs = 0L;
            } else {
                handleExitBackPress();
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void handleExitBackPress() {
        if (isDestroyed() || isFinishing()) return;
        long now = SystemClock.elapsedRealtime();
        if (now - lastBackPressMs <= EXIT_BACK_INTERVAL_MS) {
            lastBackPressMs = 0L;
            MainActivity.super.onBackPressed();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次退出 Quovia", Toast.LENGTH_SHORT).show();
        }
    }

    @Override protected void onSaveInstanceState(Bundle state) { updater.saveState(state); super.onSaveInstanceState(state); }

    @Override protected void onPause() {
        appInBackground = true;
        ChatKeepAliveService.setAppInBackground(true);
        updater.onPause();
        super.onPause();
        if (web != null && activeStreamsCount <= 0 && !readAloudActive) {
            web.onPause();
        }
    }

    @Override protected void onResume() {
        super.onResume();
        appInBackground = false;
        ChatKeepAliveService.setAppInBackground(false);
        if (web != null) web.onResume();
        if (updater != null) updater.onResume();
        if (activeStreamsCount > 0 || readAloudActive) syncKeepAliveService();
    }

    @Override protected void onStop() {
        audioRecorder.cancelActive();
        super.onStop();
    }

    @Override protected void onDestroy() {
        trustedPageLoaded = false;
        activeStreamsCount = 0;
        readAloudActive = false;
        ChatKeepAliveService.setAppInBackground(false);
        ChatKeepAliveService.stopKeepAlive(this);
        updater.destroy();
        audioRecorder.destroy();
        fileBridge.destroy();
        if (microphoneRequest != null) microphoneRequest.deny();
        destroyWebView(web);
        super.onDestroy();
    }
}
