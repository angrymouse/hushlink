package tech.hushlink.app.background;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

@CapacitorPlugin(
    name = "BackgroundSession",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = {
                Manifest.permission.MODIFY_AUDIO_SETTINGS,
                Manifest.permission.RECORD_AUDIO
            }
        ),
        @Permission(
            alias = "notifications",
            strings = {
                Manifest.permission.POST_NOTIFICATIONS
            }
        ),
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        )
    }
)
public class BackgroundSessionPlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        try {
            startSession(call);
        } catch (Exception ex) {
            call.reject("Failed to start the Android background session.", ex);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            if (!BackgroundSessionStore.isServiceRunning(getContext())) {
                BackgroundSessionService.cancelForegroundNotification(getContext());
                call.resolve(statusObject());
                return;
            }

            Intent intent = new Intent(getContext(), BackgroundSessionService.class);
            intent.setAction(BackgroundSessionService.ACTION_STOP);
            getContext().startService(intent);
            call.resolve(statusObject());
        } catch (Exception ex) {
            call.reject("Failed to stop the Android background session.", ex);
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void enterPictureInPicture(PluginCall call) {
        JSObject result = new JSObject();
        result.put("supported", false);
        result.put("active", false);
        call.resolve(result);
    }

    @PluginMethod
    public void openBatteryOptimizationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(statusObject());
        } catch (Exception ex) {
            call.reject("Failed to open battery optimization settings.", ex);
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception ex) {
            call.reject("Failed to open app settings.", ex);
        }
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception ex) {
            call.reject("Failed to open notification settings.", ex);
        }
    }

    private void startSession(PluginCall call) {
        Context context = getContext();
        String title = call.getString("notificationTitle", getContext().getString(tech.hushlink.app.R.string.background_session_notification_title));
        String text = call.getString("notificationText", getContext().getString(tech.hushlink.app.R.string.background_session_notification_text));
        boolean autoPip = call.getBoolean("autoPip", false);

        Intent intent = new Intent(context, BackgroundSessionService.class);
        intent.setAction(BackgroundSessionService.ACTION_START);
        intent.putExtra(BackgroundSessionService.EXTRA_NOTIFICATION_TITLE, title);
        intent.putExtra(BackgroundSessionService.EXTRA_NOTIFICATION_TEXT, text);
        intent.putExtra(BackgroundSessionService.EXTRA_AUTO_PIP, autoPip);
        ContextCompat.startForegroundService(context, intent);

        call.resolve(statusObject());
    }

    private JSObject statusObject() {
        JSObject result = new JSObject();
        Context context = getContext();
        PowerManager powerManager = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        boolean ignoringBatteryOptimizations =
            powerManager != null &&
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || powerManager.isIgnoringBatteryOptimizations(context.getPackageName()));

        result.put("active", BackgroundSessionStore.isServiceRunning(context));
        result.put("autoPip", false);
        result.put("supported", true);
        result.put("ignoringBatteryOptimizations", ignoringBatteryOptimizations);
        result.put("canEnterPictureInPicture", false);
        return result;
    }
}
