package tech.hushlink.app.background;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.media.AudioAttributes;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import tech.hushlink.app.MainActivity;
import tech.hushlink.app.R;

public class BackgroundSessionService extends Service {

    public static final String ACTION_START = "tech.hushlink.app.background.START";
    public static final String ACTION_STOP = "tech.hushlink.app.background.STOP";
    public static final String EXTRA_NOTIFICATION_TITLE = "notificationTitle";
    public static final String EXTRA_NOTIFICATION_TEXT = "notificationText";
    public static final String EXTRA_AUTO_PIP = "autoPip";

    private static final String CHANNEL_ID = "hushlink_background_session";
    private static final int NOTIFICATION_ID = 4011;

    private PowerManager.WakeLock wakeLock;
    private Integer previousAudioMode;
    private Boolean previousMicrophoneMute;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {
            stopSession();
            return START_NOT_STICKY;
        }

        String title = intent != null ? intent.getStringExtra(EXTRA_NOTIFICATION_TITLE) : null;
        String text = intent != null ? intent.getStringExtra(EXTRA_NOTIFICATION_TEXT) : null;
        boolean autoPip = intent != null && intent.getBooleanExtra(EXTRA_AUTO_PIP, false);

        try {
            ensureNotificationChannel();
            prepareAudioInput();
            acquireWakeLock();
            startForegroundSession(title, text);
            BackgroundSessionStore.setAutoPipEnabled(this, autoPip);
            BackgroundSessionStore.setActive(this, true);
            return START_STICKY;
        } catch (Exception ex) {
            BackgroundSessionStore.setActive(this, false);
            restoreAudioInput();
            releaseWakeLock();
            stopSelf();
            return START_NOT_STICKY;
        }
    }

    @Override
    public void onDestroy() {
        cancelForegroundNotification();
        restoreAudioInput();
        releaseWakeLock();
        BackgroundSessionStore.setActive(this, false);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void stopSession() {
        BackgroundSessionStore.setActive(this, false);
        restoreAudioInput();
        releaseWakeLock();
        stopForeground(STOP_FOREGROUND_REMOVE);
        cancelForegroundNotification();
        stopSelf();
    }

    private void prepareAudioInput() {
        AudioManager audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager == null) {
            return;
        }

        previousAudioMode = audioManager.getMode();
        previousMicrophoneMute = audioManager.isMicrophoneMute();

        if (audioManager.isMicrophoneMute()) {
            audioManager.setMicrophoneMute(false);
        }

        if (audioManager.getMode() != AudioManager.MODE_NORMAL) {
            audioManager.setMode(AudioManager.MODE_NORMAL);
        }
    }

    private void restoreAudioInput() {
        AudioManager audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager == null) {
            return;
        }

        if (previousMicrophoneMute != null && audioManager.isMicrophoneMute() != previousMicrophoneMute) {
            audioManager.setMicrophoneMute(previousMicrophoneMute);
        }

        if (previousAudioMode != null && audioManager.getMode() != previousAudioMode) {
            audioManager.setMode(previousAudioMode);
        }

        previousAudioMode = null;
        previousMicrophoneMute = null;
    }

    private void acquireWakeLock() {
        PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (powerManager == null) {
            return;
        }

        if (wakeLock == null) {
            wakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hushlink:background-session");
            wakeLock.setReferenceCounted(false);
        }

        if (!wakeLock.isHeld()) {
            wakeLock.acquire();
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
    }

    private void startForegroundSession(String title, String text) {
        Notification notification = buildNotification(title, text);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            return;
        }

        startForeground(NOTIFICATION_ID, notification);
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }

        NotificationManager notificationManager = getSystemService(NotificationManager.class);
        if (notificationManager == null) {
            return;
        }

        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            getString(R.string.background_session_channel_name),
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription(getString(R.string.background_session_channel_description));
        channel.enableVibration(false);
        channel.setShowBadge(false);
        channel.setSound(null, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
        notificationManager.createNotificationChannel(channel);
    }

    public static void cancelForegroundNotification(Context context) {
        NotificationManager notificationManager = context.getSystemService(NotificationManager.class);
        if (notificationManager == null) {
            return;
        }

        notificationManager.cancel(NOTIFICATION_ID);
    }

    private void cancelForegroundNotification() {
        NotificationManager notificationManager = getSystemService(NotificationManager.class);
        if (notificationManager == null) {
            return;
        }

        notificationManager.cancel(NOTIFICATION_ID);
    }

    private Notification buildNotification(String title, String text) {
        Intent launchIntent = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title != null ? title : getString(R.string.background_session_notification_title))
            .setContentText(text != null ? text : getString(R.string.background_session_notification_text))
            .setSmallIcon(R.drawable.ic_stat_hushlink)
            .setOngoing(true)
            .setAutoCancel(false)
            .setSilent(true)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(contentIntent)
            .build();

        notification.flags |= Notification.FLAG_NO_CLEAR;
        notification.flags |= Notification.FLAG_ONGOING_EVENT;
        notification.flags |= Notification.FLAG_FOREGROUND_SERVICE;
        return notification;
    }
}
