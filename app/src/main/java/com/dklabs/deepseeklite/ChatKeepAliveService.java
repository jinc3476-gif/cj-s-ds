package com.dklabs.deepseeklite;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Lightweight dataSync foreground service keeping active chat streams and read-aloud alive
 * across background transitions, plus completion notifications when replies finish in background.
 */
public final class ChatKeepAliveService extends Service {
    public static final String CHANNEL_ACTIVE = "quovia_chat_active";
    public static final String CHANNEL_DONE = "quovia_chat_done";
    public static final String EXTRA_SESSION_ID = "extra_session_id";

    private static final String EXTRA_COUNT = "extra_count";
    private static final String EXTRA_TITLE = "extra_title";
    private static final int NOTIFICATION_ID_ACTIVE = 1001;
    private static final int NOTIFICATION_ID_DONE_BASE = 2000;

    private static volatile boolean running;
    private static volatile boolean appInBackground;

    static void setAppInBackground(boolean background) {
        appInBackground = background;
    }

    static boolean isAppInBackground() {
        return appInBackground;
    }

    public static void startKeepAlive(Context context, int count, String title) {
        if (context == null) return;
        Context appContext = context.getApplicationContext();
        ensureChannels(appContext);
        String safeTitle = sanitizeNotificationText(title, "Quovia", 60);
        if (running) {
            NotificationManager manager = appContext.getSystemService(NotificationManager.class);
            if (manager != null) {
                try {
                    manager.notify(NOTIFICATION_ID_ACTIVE, buildActiveNotification(appContext, count, safeTitle));
                    return;
                } catch (Exception ignored) { /* Fall through to service start attempt. */ }
            }
        }
        Intent intent = new Intent(appContext, ChatKeepAliveService.class);
        intent.putExtra(EXTRA_COUNT, count);
        intent.putExtra(EXTRA_TITLE, safeTitle);
        try {
            ContextCompat.startForegroundService(appContext, intent);
        } catch (Exception ignored) {
            // Android 12~15 may reject starting a foreground service while the app is already backgrounded.
        }
    }

    public static void stopKeepAlive(Context context) {
        running = false;
        if (context == null) return;
        Context appContext = context.getApplicationContext();
        try {
            appContext.stopService(new Intent(appContext, ChatKeepAliveService.class));
        } catch (Exception ignored) { }
        NotificationManager manager = appContext.getSystemService(NotificationManager.class);
        if (manager != null) {
            try { manager.cancel(NOTIFICATION_ID_ACTIVE); } catch (Exception ignored) { }
        }
    }

    public static void notifyReplyComplete(Context context, String sessionId, String title, String preview) {
        if (context == null || !appInBackground) return;
        Context appContext = context.getApplicationContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(appContext, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ensureChannels(appContext);
        NotificationManager manager = appContext.getSystemService(NotificationManager.class);
        if (manager == null) return;

        String safeTitle = sanitizeNotificationText(title, "Quovia 回复已完成", 80);
        String safePreview = sanitizeNotificationText(preview, "点击查看回复内容", 240);
        int notificationId = NOTIFICATION_ID_DONE_BASE
                + (sessionId == null || sessionId.isEmpty() ? 0 : (sessionId.hashCode() & 0x7FFF));

        Intent openIntent = new Intent(appContext, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (sessionId != null && !sessionId.isEmpty()) {
            openIntent.putExtra(EXTRA_SESSION_ID, sessionId);
        }
        PendingIntent contentIntent = PendingIntent.getActivity(
                appContext,
                notificationId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notification = new NotificationCompat.Builder(appContext, CHANNEL_DONE)
                .setSmallIcon(R.drawable.ic_stat_quovia)
                .setContentTitle(safeTitle)
                .setContentText(safePreview)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(safePreview))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setContentIntent(contentIntent)
                .build();
        try {
            manager.notify(notificationId, notification);
        } catch (SecurityException ignored) { }
    }

    static void ensureChannels(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;

        NotificationChannel active = new NotificationChannel(
                CHANNEL_ACTIVE,
                "后台对话保持",
                NotificationManager.IMPORTANCE_LOW
        );
        active.setDescription("在后台生成回复或朗读时保持连接不中断");
        active.setShowBadge(false);
        active.setSound(null, null);
        active.enableVibration(false);
        manager.createNotificationChannel(active);

        NotificationChannel done = new NotificationChannel(
                CHANNEL_DONE,
                "回复完成提醒",
                NotificationManager.IMPORTANCE_DEFAULT
        );
        done.setDescription("切到后台后在回复生成完成时发送通知");
        manager.createNotificationChannel(done);
    }

    private static Notification buildActiveNotification(Context context, int count, String title) {
        Intent openIntent = new Intent(context, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                context,
                NOTIFICATION_ID_ACTIVE,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        String body;
        if (count > 1) {
            body = "正在生成 " + count + " 条回复，保持后台连接中…";
        } else if (count == 1) {
            body = "正在生成回复，保持后台连接中…";
        } else {
            body = "正在后台朗读，保持音频运行中…";
        }
        return new NotificationCompat.Builder(context, CHANNEL_ACTIVE)
                .setSmallIcon(R.drawable.ic_stat_quovia)
                .setContentTitle(sanitizeNotificationText(title, "Quovia", 60))
                .setContentText(body)
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(contentIntent)
                .build();
    }

    static String sanitizeNotificationText(String text, String fallback, int maxChars) {
        if (text == null) return fallback;
        String collapsed = text.replaceAll("[\\r\\n\\t]+", " ").trim();
        if (collapsed.isEmpty()) return fallback;
        if (collapsed.length() <= maxChars) return collapsed;
        return collapsed.substring(0, Math.max(1, maxChars - 1)) + "…";
    }

    @Override public void onCreate() {
        super.onCreate();
        ensureChannels(this);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannels(this);
        int count = intent != null ? intent.getIntExtra(EXTRA_COUNT, 1) : 1;
        String title = intent != null ? intent.getStringExtra(EXTRA_TITLE) : "Quovia";
        Notification notification = buildActiveNotification(this, count, title);
        try {
            int fgsType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                    : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID_ACTIVE, notification, fgsType);
            running = true;
        } catch (Exception error) {
            running = false;
            stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    @Override public void onTimeout(int startId) {
        running = false;
        stopSelf(startId);
    }

    @Override public void onTimeout(int startId, int fgsType) {
        running = false;
        stopSelf(startId);
    }

    @Override public void onDestroy() {
        running = false;
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) { }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }
}
