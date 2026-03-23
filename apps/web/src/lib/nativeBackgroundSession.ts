"use client";

import { LocalNotifications } from "@capacitor/local-notifications";
import { Capacitor, registerPlugin, type PermissionState } from "@capacitor/core";

export interface NativeBackgroundSessionStatus {
  active: boolean;
  autoPip: boolean;
  supported: boolean;
  ignoringBatteryOptimizations: boolean;
  canEnterPictureInPicture: boolean;
}

export interface NativeBackgroundSessionPermissions {
  microphone: PermissionState;
  notifications: PermissionState;
  location: PermissionState;
}

interface NativeBackgroundSessionPlugin {
  start(options?: {
    notificationTitle?: string;
    notificationText?: string;
    autoPip?: boolean;
  }): Promise<NativeBackgroundSessionStatus>;
  stop(): Promise<NativeBackgroundSessionStatus>;
  status(): Promise<NativeBackgroundSessionStatus>;
  openBatteryOptimizationSettings(): Promise<NativeBackgroundSessionStatus>;
  openAppSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  requestPermissions(options?: { permissions?: string[] }): Promise<Record<string, PermissionState>>;
  checkPermissions(): Promise<Record<string, PermissionState>>;
}

const BackgroundSession = registerPlugin<NativeBackgroundSessionPlugin>("BackgroundSession");
const ARMED_NOTIFICATION_ID = 4102;

const unsupportedStatus: NativeBackgroundSessionStatus = {
  active: false,
  autoPip: false,
  supported: false,
  ignoringBatteryOptimizations: false,
  canEnterPictureInPicture: false,
};

const unsupportedPermissions: NativeBackgroundSessionPermissions = {
  microphone: "prompt",
  notifications: "prompt",
  location: "prompt",
};

export function isNativeBackgroundSessionAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

function normalizePermissionState(value: PermissionState | undefined): PermissionState {
  if (value === "granted" || value === "denied" || value === "prompt-with-rationale" || value === "prompt") {
    return value;
  }

  return "prompt";
}

function normalizePermissions(permissions: Record<string, PermissionState> | undefined): NativeBackgroundSessionPermissions {
  return {
    microphone: normalizePermissionState(permissions?.microphone),
    notifications: normalizePermissionState(permissions?.notifications),
    location: normalizePermissionState(permissions?.location),
  };
}

export async function startNativeBackgroundSession(): Promise<NativeBackgroundSessionStatus> {
  if (!isNativeBackgroundSessionAvailable()) {
    return unsupportedStatus;
  }

  try {
    return await BackgroundSession.start({
      notificationTitle: "Hush Link is on",
      notificationText: "Listening is active. Tap to return to the app.",
      autoPip: false,
    });
  } catch {
    return unsupportedStatus;
  }
}

export async function stopNativeBackgroundSession(): Promise<NativeBackgroundSessionStatus> {
  if (!isNativeBackgroundSessionAvailable()) {
    return unsupportedStatus;
  }

  try {
    return await BackgroundSession.stop();
  } catch {
    return unsupportedStatus;
  }
}

export async function getNativeBackgroundSessionStatus(): Promise<NativeBackgroundSessionStatus> {
  if (!isNativeBackgroundSessionAvailable()) {
    return unsupportedStatus;
  }

  try {
    return await BackgroundSession.status();
  } catch {
    return unsupportedStatus;
  }
}

export async function getNativeBackgroundSessionPermissions(): Promise<NativeBackgroundSessionPermissions> {
  if (!isNativeBackgroundSessionAvailable()) {
    return unsupportedPermissions;
  }

  try {
    return normalizePermissions(await BackgroundSession.checkPermissions());
  } catch {
    return unsupportedPermissions;
  }
}

export async function requestNativeBackgroundSessionPermissions(
  permissions: Array<keyof NativeBackgroundSessionPermissions> = ["microphone", "notifications", "location"],
): Promise<NativeBackgroundSessionPermissions> {
  if (!isNativeBackgroundSessionAvailable()) {
    return unsupportedPermissions;
  }

  try {
    return normalizePermissions(await BackgroundSession.requestPermissions({ permissions }));
  } catch {
    return unsupportedPermissions;
  }
}

export async function openNativeBatteryOptimizationSettings(): Promise<void> {
  if (!isNativeBackgroundSessionAvailable()) {
    return;
  }

  try {
    await BackgroundSession.openBatteryOptimizationSettings();
  } catch {
    // Best-effort only.
  }
}

export async function openNativeAppSettings(): Promise<void> {
  if (!isNativeBackgroundSessionAvailable()) {
    return;
  }

  try {
    await BackgroundSession.openAppSettings();
  } catch {
    // Best-effort only.
  }
}

export async function openNativeNotificationSettings(): Promise<void> {
  if (!isNativeBackgroundSessionAvailable()) {
    return;
  }

  try {
    await BackgroundSession.openNotificationSettings();
  } catch {
    // Best-effort only.
  }
}

export async function showNativeArmedNotification(): Promise<void> {
  if (!isNativeBackgroundSessionAvailable()) {
    return;
  }

  try {
    // Keep the Android foreground-service notification as the single pinned armed-state notification.
    await clearNativeArmedNotification();
  } catch {
    // Best-effort only.
  }
}

export async function clearNativeArmedNotification(): Promise<void> {
  if (!isNativeBackgroundSessionAvailable()) {
    return;
  }

  try {
    await LocalNotifications.cancel({
      notifications: [{ id: ARMED_NOTIFICATION_ID }],
    });
    const delivered = await LocalNotifications.getDeliveredNotifications();
    const armedNotifications = delivered.notifications.filter((notification) => notification.id === ARMED_NOTIFICATION_ID);
    if (armedNotifications.length > 0) {
      await LocalNotifications.removeDeliveredNotifications({
        notifications: armedNotifications,
      });
    }
  } catch {
    // Best-effort only.
  }
}
