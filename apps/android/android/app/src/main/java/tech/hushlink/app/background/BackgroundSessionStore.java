package tech.hushlink.app.background;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;

import java.util.List;

public final class BackgroundSessionStore {

    private static final String PREFS_NAME = "hushlink_background_session";
    private static final String KEY_ACTIVE = "active";
    private static final String KEY_AUTO_PIP = "auto_pip";

    private BackgroundSessionStore() {}

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static boolean isActive(Context context) {
        return preferences(context).getBoolean(KEY_ACTIVE, false);
    }

    public static boolean isServiceRunning(Context context) {
        ActivityManager activityManager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        if (activityManager == null) {
            return false;
        }

        List<ActivityManager.RunningServiceInfo> services = activityManager.getRunningServices(Integer.MAX_VALUE);
        for (ActivityManager.RunningServiceInfo service : services) {
            if (BackgroundSessionService.class.getName().equals(service.service.getClassName())) {
                return true;
            }
        }

        return false;
    }

    public static void setActive(Context context, boolean active) {
        preferences(context).edit().putBoolean(KEY_ACTIVE, active).apply();
    }

    public static boolean isAutoPipEnabled(Context context) {
        return preferences(context).getBoolean(KEY_AUTO_PIP, false);
    }

    public static void setAutoPipEnabled(Context context, boolean enabled) {
        preferences(context).edit().putBoolean(KEY_AUTO_PIP, enabled).apply();
    }
}
