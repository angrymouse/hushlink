"use client";

import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { useVeilStore } from "@/lib/store";
import {
  alertsClient,
  buildWatchUrl,
  geolocationToPayload,
  type AlertLocationPayload,
  type ChannelStatus,
} from "@/lib/alerts";
import {
  canArmPictureInPicture,
  isArmedPictureInPictureActive,
  primeArmedMediaSession,
  requestArmedPictureInPicture,
  stopArmedMediaSession,
} from "@/lib/armedMedia";
import { backendClient, type BackendStatus, type BackendStats, type CaptureState } from "@/lib/backend";
import { primeEncryptedAudioCaptureContext } from "@/lib/encryptedAudioTransport";
import {
  clearNativeArmedNotification,
  getNativeBackgroundSessionStatus,
  getNativeBackgroundSessionPermissions,
  isNativeBackgroundSessionAvailable,
  openNativeAppSettings,
  openNativeBatteryOptimizationSettings,
  openNativeNotificationSettings,
  requestNativeBackgroundSessionPermissions,
  showNativeArmedNotification,
  startNativeBackgroundSession,
  stopNativeBackgroundSession,
} from "@/lib/nativeBackgroundSession";
import type { PermissionState } from "@capacitor/core";

const backgroundPauseWarning =
  "Hush Link was backgrounded or the phone was locked, and the live session did not stay up. The app is reconnecting now.";
const androidLocationSettingsHint = "Open App info > Permissions > Location";

function isAndroidPermissionWarning(message: string): boolean {
  return (
    message.startsWith("Android microphone permission is required") ||
    message.startsWith("Allow microphone access to arm Hush Link") ||
    message.startsWith("Android location permission is blocked") ||
    message.startsWith("Allow location access if you want live coordinates") ||
    message.startsWith("Location permission denied.") ||
    message.startsWith("Microphone permission is granted. For reliable Android background mode") ||
    message.startsWith("Android notifications are blocked") ||
    message.startsWith("Allow notifications so Android can keep") ||
    message.startsWith("Allow notifications before arming")
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function getCaptureRecoveryWarning(state: CaptureState): string {
  if (state === "ended") {
    return "The browser ended the microphone track while Hush Link was backgrounded. Reconnecting now.";
  }

  return "The browser paused the microphone while Hush Link was backgrounded. Reconnecting now.";
}

function setMediaSessionAction(action: string, handler: MediaSessionActionHandler | null): void {
  if (!("mediaSession" in navigator)) {
    return;
  }

  try {
    navigator.mediaSession.setActionHandler(action as MediaSessionAction, handler);
  } catch {
    // Some browsers expose mediaSession but not every action.
  }
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function ArmedScreen() {
  const {
    setScreen,
    isArmed,
    setArmed,
    alertPhase,
    setAlertPhase,
    incrementChunks,
    totalChunksProcessed,
    alertConfig,
    duressPhrases,
    watchChannelToken,
    watchChannelOwnerSecret,
    ensureWatchChannel,
  } = useVeilStore();
  const [countdown, setCountdown] = useState(0);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chunksRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alertResetRef = useRef<number | null>(null);

  // ── Real backend connection ───────────────
  const [backendStatus, setBackendStatus] = useState<BackendStatus>("disconnected");
  const [backendStats, setBackendStats] = useState<BackendStats | null>(null);
  const [ownerStatus, setOwnerStatus] = useState<ChannelStatus | null>(null);
  const [connectStep, setConnectStep] = useState("");
  const [locationStatus, setLocationStatus] = useState<"idle" | "requesting" | "ready" | "denied" | "unsupported">(
    "idle",
  );
  const [uptime, setUptime] = useState(0);
  const [runtimeWarning, setRuntimeWarning] = useState("");
  const [captureState, setCaptureState] = useState<CaptureState>("inactive");
  const [pipSupported, setPipSupported] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const [nativeBackgroundSupported, setNativeBackgroundSupported] = useState(false);
  const [nativeBackgroundActive, setNativeBackgroundActive] = useState(false);
  const [showSystemDetails, setShowSystemDetails] = useState(false);
  const [ignoringBatteryOptimizations, setIgnoringBatteryOptimizations] = useState(false);
  const [microphonePermissionState, setMicrophonePermissionState] = useState<PermissionState>("prompt");
  const [notificationPermissionState, setNotificationPermissionState] = useState<PermissionState>("prompt");
  const [locationPermissionState, setLocationPermissionState] = useState<PermissionState>("prompt");
  const uptimeRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const alertPhaseRef = useRef(alertPhase);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const originalTitleRef = useRef<string>("");
  const hiddenWhileArmedRef = useRef(false);
  const activationRequestedRef = useRef(false);
  const resolvingAlertRef = useRef(false);
  const lastKnownLocationRef = useRef<AlertLocationPayload | null>(null);
  const reconnectingSessionRef = useRef(false);
  const captureRecoveryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const acquireWakeLockRef = useRef<() => Promise<void>>(async () => {});
  const releaseWakeLockRef = useRef<() => Promise<void>>(async () => {});
  const startBackgroundAudioRef = useRef<() => Promise<void>>(async () => {});
  const stopBackgroundAudioRef = useRef<() => Promise<void>>(async () => {});
  const resumeAfterBackgroundRef = useRef<() => Promise<void>>(async () => {});

  // ── Audio visualization ───────────────────
  const [audioLevels, setAudioLevels] = useState<number[]>(new Array(64).fill(0));
  const visualizerContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number>(0);
  const locationWatchIdRef = useRef<number | null>(null);
  const configuredPhrases = useMemo(
    () => duressPhrases.map((phrase) => phrase.phrase.trim()).filter(Boolean),
    [duressPhrases],
  );
  const watchUrl = useMemo(() => buildWatchUrl(watchChannelToken), [watchChannelToken]);

  useEffect(() => {
    alertPhaseRef.current = alertPhase;
  }, [alertPhase]);

  useEffect(() => {
    if (!isArmed || alertPhase !== "idle") {
      setShowSystemDetails(false);
    }
  }, [alertPhase, isArmed]);

  useEffect(() => {
    const nativeSupported = isNativeBackgroundSessionAvailable();
    setNativeBackgroundSupported(nativeSupported);
    setPipSupported(nativeSupported ? false : canArmPictureInPicture());
    setPipActive(nativeSupported ? false : isArmedPictureInPictureActive());

    const sync = () => {
      setPipActive(isArmedPictureInPictureActive());
    };

    document.addEventListener("enterpictureinpicture", sync as EventListener);
    document.addEventListener("leavepictureinpicture", sync as EventListener);

    return () => {
      document.removeEventListener("enterpictureinpicture", sync as EventListener);
      document.removeEventListener("leavepictureinpicture", sync as EventListener);
    };
  }, []);

  useEffect(() => {
    if (!isNativeBackgroundSessionAvailable()) {
      return;
    }

    let cancelled = false;
    void getNativeBackgroundSessionStatus().then((status) => {
      if (cancelled) {
        return;
      }

      if (!isArmed && status.active) {
        void stopNativeBackgroundSession().then((nextStatus) => {
          if (cancelled) {
            return;
          }
          setNativeBackgroundActive(nextStatus.active);
          setIgnoringBatteryOptimizations(nextStatus.ignoringBatteryOptimizations);
        });
        return;
      }

      setNativeBackgroundActive(status.active);
      setIgnoringBatteryOptimizations(status.ignoringBatteryOptimizations);
      if (!status.active) {
        void clearNativeArmedNotification();
      }
    });
    void getNativeBackgroundSessionPermissions().then((permissions) => {
      if (cancelled) {
        return;
      }
      setMicrophonePermissionState(permissions.microphone);
      setNotificationPermissionState(permissions.notifications);
      setLocationPermissionState(permissions.location);
    });

    return () => {
      cancelled = true;
    };
  }, [isArmed]);

  useEffect(() => {
    if (!nativeBackgroundSupported || !isArmed) {
      return;
    }

    let cancelled = false;
    const sync = async () => {
      const [status, permissions] = await Promise.all([
        getNativeBackgroundSessionStatus(),
        getNativeBackgroundSessionPermissions(),
      ]);
      if (cancelled) {
        return;
      }
      setNativeBackgroundActive(status.active);
      setIgnoringBatteryOptimizations(status.ignoringBatteryOptimizations);
      setMicrophonePermissionState(permissions.microphone);
      setNotificationPermissionState(permissions.notifications);
      setLocationPermissionState(permissions.location);
    };

    void sync();
    const interval = window.setInterval(() => {
      void sync();
    }, 3000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [isArmed, nativeBackgroundSupported]);

  const releaseWakeLock = useCallback(async () => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;

    if (!sentinel) {
      return;
    }

    try {
      await sentinel.release();
    } catch {
      // Best-effort cleanup only.
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (!isArmed || typeof document === "undefined" || document.visibilityState !== "visible") {
      return;
    }

    const wakeLockApi = "wakeLock" in navigator ? navigator.wakeLock : undefined;
    if (!wakeLockApi) {
      setRuntimeWarning(
        "Keep Hush Link open and the screen on while armed. This browser does not support screen wake lock.",
      );
      return;
    }

    if (wakeLockRef.current && !wakeLockRef.current.released) {
      return;
    }

    try {
      const sentinel = await wakeLockApi.request("screen");
      sentinel.addEventListener("release", () => {
        if (wakeLockRef.current === sentinel) {
          wakeLockRef.current = null;
        }
      });
      wakeLockRef.current = sentinel;
    } catch {
      setRuntimeWarning("Keep Hush Link open and the screen on while armed. The browser did not grant a wake lock.");
    }
  }, [isArmed]);

  const stopBackgroundAudio = useCallback(async () => {
    stopArmedMediaSession();
    if (isNativeBackgroundSessionAvailable()) {
      const status = await stopNativeBackgroundSession();
      setNativeBackgroundActive(status.active);
      setIgnoringBatteryOptimizations(status.ignoringBatteryOptimizations);
      await clearNativeArmedNotification();
    }

    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.metadata = null;
      if (typeof navigator.mediaSession.setMicrophoneActive === "function") {
        void navigator.mediaSession.setMicrophoneActive(false).catch(() => {
          // Best-effort only.
        });
      }
    }

    setMediaSessionAction("play", null);
    setMediaSessionAction("pause", null);
    setMediaSessionAction("stop", null);
    setMediaSessionAction("enterpictureinpicture", null);
    setPipActive(false);
  }, []);

  const startBackgroundAudio = useCallback(async () => {
    if (!isArmed || typeof window === "undefined") {
      return;
    }

    if (isNativeBackgroundSessionAvailable()) {
      stopArmedMediaSession();
      setMediaSessionAction("play", null);
      setMediaSessionAction("pause", null);
      setMediaSessionAction("stop", null);
      setMediaSessionAction("enterpictureinpicture", null);
      setPipActive(false);

      const status = await startNativeBackgroundSession();
      setNativeBackgroundActive(status.active);
      setIgnoringBatteryOptimizations(status.ignoringBatteryOptimizations);
      await showNativeArmedNotification();
      if (!status.active) {
        setRuntimeWarning(
          "Android background service did not start. Keep Hush Link visible until background mode is active.",
        );
      }
      return;
    }

    if (!originalTitleRef.current) {
      originalTitleRef.current = document.title;
    }
    document.title = "Hush Link Session";

    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = "playing";
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: "Hush Link Session",
          artist: "Active",
          album: "Audio",
        });
      }
      if (typeof navigator.mediaSession.setMicrophoneActive === "function") {
        void navigator.mediaSession.setMicrophoneActive(true).catch(() => {
          // Best-effort only.
        });
      }
    }

    setMediaSessionAction("play", () => {
      void primeArmedMediaSession();
    });
    setMediaSessionAction("pause", () => {});
    setMediaSessionAction("stop", () => {});
    setMediaSessionAction("enterpictureinpicture", () => {
      void requestArmedPictureInPicture().then((active) => {
        setPipActive(active);
      });
    });

    await primeArmedMediaSession();
    setPipActive(isArmedPictureInPictureActive());
  }, [isArmed]);

  // ── Connect to Encore when armed ──────────
  const connect = useCallback(async () => {
    setConnectStep("Connecting to server...");

    backendClient.setCallbacks(
      (status) => {
        setBackendStatus(status);
        if (status === "connected") {
          setConnectStep("");
          uptimeRef.current = setInterval(() => setUptime((u) => u + 1), 1000);
        }
      },
      (stats) => {
        setBackendStats(stats);
      },
      (matchedPhrase) => {
        setConnectStep(`Phrase matched: ${matchedPhrase}`);
      },
      (state) => {
        setCaptureState(state);
      },
    );

    try {
      setConnectStep("Setting up secure audio connection...");
      await backendClient.connect(configuredPhrases, watchChannelToken, watchChannelOwnerSecret);

      // Hook up audio visualization from the local mic stream
      const stream = backendClient.getStream();
      if (stream) {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.75;
        const source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);

        visualizerContextRef.current = ctx;
        analyserRef.current = analyser;

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(dataArray);
          setAudioLevels(Array.from(dataArray).map((v) => v / 255));
          rafRef.current = requestAnimationFrame(tick);
        };
        tick();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Connection failed";
      // Never show more than ~120 chars — prevents raw HTML dumps.
      setConnectStep(message.length > 120 ? `${message.slice(0, 120)}...` : message);
      setBackendStatus("error");
    }
  }, [configuredPhrases, watchChannelOwnerSecret, watchChannelToken]);

  const disconnect = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (retryRef.current) {
      clearTimeout(retryRef.current);
      retryRef.current = null;
    }
    if (captureRecoveryRef.current) {
      clearTimeout(captureRecoveryRef.current);
      captureRecoveryRef.current = null;
    }
    if (locationWatchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(locationWatchIdRef.current);
      locationWatchIdRef.current = null;
    }
    visualizerContextRef.current?.close();
    visualizerContextRef.current = null;
    analyserRef.current = null;
    backendClient.disconnect();
    setBackendStatus("disconnected");
    setBackendStats(null);
    setCaptureState("inactive");
    setUptime(0);
    setConnectStep("");
    if (uptimeRef.current) {
      clearInterval(uptimeRef.current);
      uptimeRef.current = null;
    }
  }, []);

  const restartLiveSession = useCallback(
    async (reason: string, warning: string) => {
      if (!isArmed || reconnectingSessionRef.current) {
        return;
      }

      reconnectingSessionRef.current = true;
      setRuntimeWarning(warning);
      setConnectStep(reason);
      disconnect();

      try {
        await delay(150);
        if (!isArmed) {
          return;
        }
        await startBackgroundAudio();
        await acquireWakeLock();
        await connect();
      } finally {
        reconnectingSessionRef.current = false;
      }
    },
    [acquireWakeLock, connect, disconnect, isArmed, startBackgroundAudio],
  );

  const resumeAfterBackground = useCallback(async () => {
    if (!isArmed) {
      return;
    }

    await startBackgroundAudio();
    await acquireWakeLock();

    if (!hiddenWhileArmedRef.current) {
      return;
    }

    if (backendStatus !== "connected") {
      await restartLiveSession("Reconnecting live session...", backgroundPauseWarning);
      return;
    }

    const latestCaptureState = backendClient.getCaptureState();
    if (latestCaptureState !== "live") {
      await restartLiveSession("Restoring microphone...", getCaptureRecoveryWarning(latestCaptureState));
      return;
    }

    setRuntimeWarning((current) =>
      current === backgroundPauseWarning || current === getCaptureRecoveryWarning("muted") || current === getCaptureRecoveryWarning("ended")
        ? ""
        : current,
    );
    hiddenWhileArmedRef.current = false;
  }, [acquireWakeLock, backendStatus, isArmed, restartLiveSession, startBackgroundAudio]);

  useEffect(() => {
    ensureWatchChannel();
  }, [ensureWatchChannel]);

  useEffect(() => {
    if (!watchChannelToken || !watchChannelOwnerSecret) {
      return;
    }

    void alertsClient.registerOwnerChannel(watchChannelToken, watchChannelOwnerSecret).catch(() => {
      // Best-effort provisioning only.
    });
  }, [watchChannelOwnerSecret, watchChannelToken]);

  useEffect(() => {
    if (!isArmed || !watchChannelToken || !watchChannelOwnerSecret) {
      setOwnerStatus(null);
      return;
    }

    let mounted = true;
    const load = async () => {
      try {
        const status = await alertsClient.getOwnerStatus(watchChannelToken, watchChannelOwnerSecret);
        if (mounted) {
          setOwnerStatus(status);
        }
      } catch {
        // Keep the local session running even if owner-state polling fails transiently.
      }
    };

    void load();
    const interval = window.setInterval(() => {
      void load();
    }, 1000);

    return () => {
      mounted = false;
      window.clearInterval(interval);
    };
  }, [isArmed, watchChannelOwnerSecret, watchChannelToken]);

  useEffect(() => {
    if (isArmed && (backendStatus === "disconnected" || backendStatus === "error")) {
      void connect();
    }
    if (!isArmed && backendStatus !== "disconnected") {
      disconnect();
    }
    // Do NOT disconnect on unmount — the WebRTC connection must survive
    // navigating to settings/phrases/etc while armed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isArmed]);

  useEffect(() => {
    if (!isArmed || !alertConfig.sendLocation || !navigator.geolocation) {
      if (!isArmed || !alertConfig.sendLocation) {
        setLocationStatus("idle");
      } else if (!navigator.geolocation) {
        setLocationStatus("unsupported");
      }
      return;
    }

    setLocationStatus("requesting");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        lastKnownLocationRef.current = geolocationToPayload(position);
        setLocationStatus("ready");
        setRuntimeWarning((current) => (current.startsWith("Location permission denied.") ? "" : current));
      },
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          setLocationStatus("denied");
          setRuntimeWarning((current) =>
            current === backgroundPauseWarning
              ? current
              : isNativeBackgroundSessionAvailable()
                ? `Location permission denied. Watchers can still be notified, but live coordinates will not update. ${androidLocationSettingsHint} if you want live coordinates in the Android app.`
                : "Location permission denied. Watchers can still be notified, but live coordinates will not update.",
          );
          return;
        }

        setLocationStatus("idle");
      },
      { enableHighAccuracy: true, maximumAge: 60_000, timeout: 10_000 },
    );
  }, [alertConfig.sendLocation, isArmed]);

  useEffect(() => {
    acquireWakeLockRef.current = acquireWakeLock;
    releaseWakeLockRef.current = releaseWakeLock;
    startBackgroundAudioRef.current = startBackgroundAudio;
    stopBackgroundAudioRef.current = stopBackgroundAudio;
    resumeAfterBackgroundRef.current = resumeAfterBackground;
  }, [acquireWakeLock, releaseWakeLock, resumeAfterBackground, startBackgroundAudio, stopBackgroundAudio]);

  useEffect(() => {
    if (!isArmed) {
      setRuntimeWarning("");
      hiddenWhileArmedRef.current = false;
      void releaseWakeLockRef.current();
      void stopBackgroundAudioRef.current();
      if (originalTitleRef.current) {
        document.title = originalTitleRef.current;
        originalTitleRef.current = "";
      }
      return;
    }

    void startBackgroundAudioRef.current();
    void acquireWakeLockRef.current();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void resumeAfterBackgroundRef.current();
        return;
      }

      hiddenWhileArmedRef.current = true;
    };

    const handlePageHide = () => {
      hiddenWhileArmedRef.current = true;
    };

    const handleForeground = () => {
      if (document.visibilityState === "visible") {
        void resumeAfterBackgroundRef.current();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handleForeground);
    window.addEventListener("focus", handleForeground);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handleForeground);
      window.removeEventListener("focus", handleForeground);
      void releaseWakeLockRef.current();
      void stopBackgroundAudioRef.current();
      if (originalTitleRef.current) {
        document.title = originalTitleRef.current;
        originalTitleRef.current = "";
      }
    };
  }, [isArmed]);

  useEffect(() => {
    if (!isArmed || !hiddenWhileArmedRef.current || backendStatus !== "connected" || captureState !== "live") {
      return;
    }

    setRuntimeWarning((current) =>
      current === backgroundPauseWarning || current === getCaptureRecoveryWarning("muted") || current === getCaptureRecoveryWarning("ended")
        ? ""
        : current,
    );
    hiddenWhileArmedRef.current = false;
  }, [backendStatus, captureState, isArmed]);

  useEffect(() => {
    if (captureRecoveryRef.current) {
      clearTimeout(captureRecoveryRef.current);
      captureRecoveryRef.current = null;
    }

    if (
      !isArmed ||
      backendStatus !== "connected" ||
      reconnectingSessionRef.current ||
      typeof document === "undefined" ||
      document.visibilityState !== "visible" ||
      (captureState !== "muted" && captureState !== "ended")
    ) {
      return;
    }

    captureRecoveryRef.current = setTimeout(() => {
      captureRecoveryRef.current = null;
      const latestCaptureState = backendClient.getCaptureState();
      if (latestCaptureState === "muted" || latestCaptureState === "ended") {
        void restartLiveSession("Restoring microphone...", getCaptureRecoveryWarning(latestCaptureState));
      }
    }, hiddenWhileArmedRef.current ? 0 : 1200);

    return () => {
      if (captureRecoveryRef.current) {
        clearTimeout(captureRecoveryRef.current);
        captureRecoveryRef.current = null;
      }
    };
  }, [backendStatus, captureState, isArmed, restartLiveSession]);

  useEffect(() => {
    if (!isArmed || backendStatus !== "error") {
      if (retryRef.current) {
        clearTimeout(retryRef.current);
        retryRef.current = null;
      }
      return;
    }

    setConnectStep("Reconnecting in 3s...");

    retryRef.current = setTimeout(() => {
      retryRef.current = null;
      // Reset to disconnected so the connection effect picks it up
      disconnect();
      // Small delay to let state settle, then reconnect
      setTimeout(() => {
        if (isArmed) {
          void connect();
        }
      }, 100);
    }, 3000);

    return () => {
      if (retryRef.current) {
        clearTimeout(retryRef.current);
        retryRef.current = null;
      }
    };
  }, [backendStatus, connect, disconnect, isArmed]);

  // Cleanup
  useEffect(() => {
    return () => {
      if (uptimeRef.current) clearInterval(uptimeRef.current);
      if (retryRef.current) clearTimeout(retryRef.current);
      if (captureRecoveryRef.current) clearTimeout(captureRecoveryRef.current);
      if (alertResetRef.current !== null) window.clearTimeout(alertResetRef.current);
    };
  }, []);

  useEffect(() => {
    if (!ownerStatus) {
      return;
    }

    if (resolvingAlertRef.current && ownerStatus.state !== "inactive") {
      return;
    }

    if (ownerStatus.state === "enabling") {
      setScreen("armed");
      if (alertPhaseRef.current !== "countdown") {
        setAlertPhase("countdown");
      }
      return;
    }

    if (ownerStatus.state === "enabled") {
      setScreen("armed");
      if (alertPhaseRef.current !== "active") {
        setAlertPhase("active");
      }
      return;
    }

    activationRequestedRef.current = false;
    if (alertPhaseRef.current === "countdown" || alertPhaseRef.current === "active") {
      setAlertPhase("idle");
    }
  }, [ownerStatus, setAlertPhase, setScreen]);

  useEffect(() => {
    if (!watchChannelToken || !watchChannelOwnerSecret || ownerStatus?.state !== "enabled") {
      if (locationWatchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(locationWatchIdRef.current);
        locationWatchIdRef.current = null;
      }
      return;
    }

    let disposed = false;
    const geolocation = navigator.geolocation;
    if (!alertConfig.sendLocation || !geolocation) {
      return;
    }

    const pushLocation = (position: GeolocationPosition) =>
      alertsClient.updateLocation(watchChannelToken, watchChannelOwnerSecret, geolocationToPayload(position));

    geolocation.getCurrentPosition(
      (position) => {
        if (!disposed) {
          lastKnownLocationRef.current = geolocationToPayload(position);
          void pushLocation(position).catch(() => {
            // Best-effort bootstrap only.
          });
        }
      },
      () => {
        // Keep the alert enabled even if GPS bootstrap fails.
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 10_000 },
    );

    locationWatchIdRef.current = geolocation.watchPosition(
      (position) => {
        if (!disposed) {
          lastKnownLocationRef.current = geolocationToPayload(position);
          void pushLocation(position).catch(() => {
            // Ignore transient GPS upload failures.
          });
        }
      },
      () => {
        // Keep the alert enabled even if live GPS updates fail.
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 15_000 },
    );

    return () => {
      disposed = true;
      if (locationWatchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(locationWatchIdRef.current);
        locationWatchIdRef.current = null;
      }
    };
  }, [alertConfig.sendLocation, ownerStatus?.state, watchChannelOwnerSecret, watchChannelToken]);

  // Chunk counter (from real server stats or local fallback)
  useEffect(() => {
    if (backendStatus === "connected") {
      chunksRef.current = setInterval(() => incrementChunks(), 200);
    }
    return () => {
      if (chunksRef.current) clearInterval(chunksRef.current);
    };
  }, [backendStatus, incrementChunks]);

  // Alert countdown
  useEffect(() => {
    if (alertPhase !== "countdown" || ownerStatus?.state !== "enabling" || !ownerStatus.enabling_at) {
      if (countdownRef.current) {
        clearInterval(countdownRef.current);
        countdownRef.current = null;
      }
      return;
    }

    const computeRemaining = () => {
      const enablingAt = new Date(ownerStatus.enabling_at as string).getTime();
      const expiresAt = enablingAt + alertConfig.cancelWindowSeconds * 1000;
      const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
      return Math.max(0, remaining);
    };

    const tick = () => {
      const remaining = computeRemaining();
      setCountdown(remaining);
      if (remaining > 0 || activationRequestedRef.current) {
        return;
      }

      activationRequestedRef.current = true;
      void alertsClient.activate(watchChannelToken, watchChannelOwnerSecret, lastKnownLocationRef.current).catch(() => {
        activationRequestedRef.current = false;
      });
    };

    tick();
    countdownRef.current = setInterval(tick, 250);
    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
      countdownRef.current = null;
    };
  }, [alertConfig.cancelWindowSeconds, alertPhase, ownerStatus, watchChannelOwnerSecret, watchChannelToken]);

  const resolveAlert = useCallback(async () => {
    activationRequestedRef.current = false;
    resolvingAlertRef.current = true;
    setOwnerStatus((current) =>
      current
        ? {
            ...current,
            active: false,
            state: "inactive",
            enabling_at: null,
            activated_at: null,
          }
        : null,
    );
    await backendClient.snoozeMatches(3).catch(() => {
      // Best-effort overlap suppression only.
    });
    void alertsClient.resolve(watchChannelToken, watchChannelOwnerSecret)
      .then((status) => {
        setOwnerStatus(status);
      })
      .catch(() => {
        // Best-effort cancel only.
      })
      .finally(() => {
        window.setTimeout(() => {
          resolvingAlertRef.current = false;
        }, 1200);
      });
  }, [watchChannelOwnerSecret, watchChannelToken]);

  const handleCancel = () => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    if (alertResetRef.current !== null) {
      window.clearTimeout(alertResetRef.current);
      alertResetRef.current = null;
    }
    setAlertPhase("cancelled");
    void resolveAlert();
    alertResetRef.current = window.setTimeout(() => {
      setAlertPhase("idle");
      alertResetRef.current = null;
    }, 2000);
  };

  const handleSimulateTrigger = () => {
    if (alertPhase !== "idle") {
      return;
    }

    void alertsClient.begin(watchChannelToken, watchChannelOwnerSecret, lastKnownLocationRef.current).catch(() => {
      // Best-effort simulation only.
    });
  };

  const handleStopAlert = () => {
    if (alertResetRef.current !== null) {
      window.clearTimeout(alertResetRef.current);
      alertResetRef.current = null;
    }
    setAlertPhase("idle");
    void resolveAlert();
  };

  const handleArmToggle = async () => {
    if (!isArmed) {
      await primeEncryptedAudioCaptureContext().catch(() => {
        // Best-effort priming only; the actual connect path will surface a hard failure.
      });

      if (isNativeBackgroundSessionAvailable()) {
        const permissions = await requestNativeBackgroundSessionPermissions(
          alertConfig.sendLocation ? ["microphone", "location", "notifications"] : ["microphone", "notifications"],
        );
        setMicrophonePermissionState(permissions.microphone);
        setLocationPermissionState(permissions.location);
        setNotificationPermissionState(permissions.notifications);

        if (permissions.microphone !== "granted") {
          setRuntimeWarning(
            permissions.microphone === "denied"
              ? "Android microphone permission is required before arming. Open App info > Permissions > Microphone and allow it, then try again. Android does not expose a separate background-microphone permission for normal apps."
              : "Allow microphone access to arm Hush Link. Android does not expose a separate background-microphone permission for normal apps.",
          );
          if (permissions.microphone === "denied") {
            handleOpenAppSettings();
          }
          return;
        }

        if (alertConfig.sendLocation && permissions.location !== "granted") {
          setRuntimeWarning(
            permissions.location === "denied"
              ? `Android location permission is blocked. ${androidLocationSettingsHint} and allow Location if you want live coordinates in the Android app.`
              : "Allow location access if you want live coordinates in the Android app.",
          );
          if (permissions.location === "denied") {
            handleOpenAppSettings();
          }
          return;
        }

        if (permissions.notifications !== "granted") {
          setRuntimeWarning(
            permissions.notifications === "denied"
              ? "Android notifications are blocked. Open Notification Settings and allow them so the foreground-service and armed notifications can stay visible while armed."
              : "Allow notifications before arming so Android can keep Hush Link visible while it is armed.",
          );
          if (permissions.notifications === "denied") {
            handleOpenNotificationSettings();
          }
          return;
        }

        setRuntimeWarning((current) => (isAndroidPermissionWarning(current) ? "" : current));
      } else {
        await primeArmedMediaSession();
        setPipActive(isArmedPictureInPictureActive());
      }
    }
    setArmed(!isArmed);
  };

  const handlePictureInPicture = async () => {
    const active = await requestArmedPictureInPicture();
    setPipActive(active);

    if (!active) {
      setRuntimeWarning(
        "Picture-in-Picture did not open. This browser may block PiP for this mode, so keep Hush Link visible while armed.",
      );
      return;
    }

    setRuntimeWarning((current) =>
      current ===
      "Picture-in-Picture did not open. This browser may block PiP for this mode, so keep Hush Link visible while armed."
        ? ""
        : current,
    );
  };

  const handleOpenBatterySettings = () => {
    void openNativeBatteryOptimizationSettings();
  };

  const handleOpenAppSettings = () => {
    void openNativeAppSettings();
  };

  const handleOpenNotificationSettings = () => {
    void openNativeNotificationSettings();
  };

  const handleEnableNotifications = async () => {
    const permissions = await requestNativeBackgroundSessionPermissions(["notifications"]);
    setNotificationPermissionState(permissions.notifications);

    if (permissions.notifications === "granted") {
      setRuntimeWarning((current) => {
        if (alertConfig.sendLocation && locationPermissionState !== "granted") {
          return locationPermissionState === "denied"
            ? `Android location permission is blocked. ${androidLocationSettingsHint} and allow Location if you want live coordinates in the Android app.`
            : "Allow location access if you want live coordinates in the Android app.";
        }

        return isAndroidPermissionWarning(current) ? "" : current;
      });
      return;
    }

    if (permissions.notifications === "denied") {
      setRuntimeWarning(
        "Android notifications are blocked. Open Notification Settings and allow them so the foreground-service notification can stay visible while armed.",
      );
      void openNativeNotificationSettings();
      return;
    }

    setRuntimeWarning(
      "Allow notifications so Android can keep the foreground-service notification visible while Hush Link is armed.",
    );
  };

  const handleEnableLocation = async () => {
    const permissions = await requestNativeBackgroundSessionPermissions(["location"]);
    setLocationPermissionState(permissions.location);

    if (permissions.location === "granted") {
      setRuntimeWarning((current) => {
        if (!isAndroidPermissionWarning(current)) {
          return current;
        }

        if (notificationPermissionState !== "granted") {
          return notificationPermissionState === "denied"
            ? "Android notifications are blocked. Open Notification Settings and allow them so the foreground-service notification can stay visible while armed."
            : "Microphone permission is granted. For reliable Android background mode, also allow notifications so the foreground-service notification can stay visible. Use Allow Notifications if Android still offers the prompt, otherwise open notification settings.";
        }

        return "";
      });
      return;
    }

    setRuntimeWarning(
      permissions.location === "denied"
        ? `Android location permission is blocked. ${androidLocationSettingsHint} and allow Location if you want live coordinates in the Android app.`
        : "Allow location access if you want live coordinates in the Android app.",
    );
  };

  // Fallback waveform bars
  const simulatedBars = useMemo(
    () =>
      Array.from({ length: 64 }, (_, i) => ({
        maxH: Math.random() * 40 + 8,
        duration: 0.7 + Math.random() * 1.0,
        delay: i * 0.03,
      })),
    [],
  );

  const isAlertActive = alertPhase === "countdown" || alertPhase === "active";
  const isLive = backendStatus === "connected";
  const hasRealAudio = isLive && analyserRef.current !== null;
  const serverSummary = isLive ? "Connected" : backendStatus === "error" ? "Error" : isArmed ? "Connecting" : "Idle";
  const sessionSummary = nativeBackgroundSupported
    ? nativeBackgroundActive
      ? "Foreground"
      : isArmed
        ? "Starting"
        : "Inactive"
    : isArmed
      ? "Armed"
      : "Inactive";
  const alertSummary =
    alertPhase === "active"
      ? "Live"
      : alertPhase === "countdown"
        ? "Countdown"
        : ownerStatus?.state === "enabled"
          ? "Enabled"
          : ownerStatus?.state === "enabling"
            ? "Enabling"
            : "Inactive";
  const micSummary = nativeBackgroundSupported
    ? microphonePermissionState === "granted"
      ? "Granted"
      : microphonePermissionState === "denied"
        ? "Blocked"
        : "Pending"
    : isLive
      ? "Active"
      : "Idle";

  const accentColor =
    alertPhase === "countdown"
      ? { r: 251, g: 191, b: 36 }
      : alertPhase === "active"
        ? { r: 248, g: 113, b: 113 }
        : { r: 77, g: 143, b: 247 };
  const c = `rgba(${accentColor.r}, ${accentColor.g}, ${accentColor.b}`;

  // ═══════════════════════════════════════════
  // CONNECTING SCREEN
  // ═══════════════════════════════════════════
  if (
    backendStatus === "connecting" &&
    alertPhase === "idle" &&
    ownerStatus?.state !== "enabling" &&
    ownerStatus?.state !== "enabled"
  ) {
    return (
      <div className="screen items-center justify-center px-5 sm:px-8" style={{ paddingTop: "22px", paddingBottom: "18px" }}>
        <div className="max-w-sm w-full text-center relative z-10">
          <div className="fade-up stagger-1 mb-6">
            <div
              className="w-5 h-5 border-2 border-border border-t-accent rounded-full mx-auto"
              style={{ animation: "spin 0.8s linear infinite" }}
            />
          </div>

          <h2
            className="fade-up stagger-2 text-sm font-semibold text-text mb-5"
            style={{ letterSpacing: "0.15em", textTransform: "uppercase" }}
          >
            Connecting to Server
          </h2>

          <div className="fade-up stagger-3 system-panel mb-6" style={{ textAlign: "left" }}>
            <div className="system-row">
              <span className="system-label">Connection</span>
              <span className="system-value">Encrypted audio</span>
            </div>
            <div className="system-row">
              <span className="system-label">Server</span>
              <span className="system-value" style={{ color: "var(--color-warning)" }}>
                Connecting
              </span>
            </div>
            <div className="system-row">
              <span className="system-label">Phrase detection</span>
              <span className="system-value">Waiting</span>
            </div>
            <div className="system-row" style={{ borderBottom: "none" }}>
              <span className="system-label">Mode</span>
              <span className="system-value">Live listening</span>
            </div>
          </div>

          <p
            className="fade-up stagger-4 text-xs text-text-muted mb-2"
            style={{ fontFamily: "var(--font-mono)", minHeight: "1.5em" }}
          >
            {connectStep}
          </p>

          <p className="fade-up stagger-5 text-[10px] text-text-muted mt-4 max-w-xs mx-auto leading-relaxed">
            Audio is analyzed in real time for your trigger phrases. Zero recordings. Keep the app open while armed.
            Locking the screen or switching apps may interrupt detection on some devices.
          </p>
        </div>
      </div>
    );
  }

  // ═══════════════════════════════════════════
  // ARMED / CONNECTED
  // ═══════════════════════════════════════════
  return (
    <div
      className="screen items-center px-5 sm:px-8 relative"
      style={{
        paddingTop: isLive ? "38px" : isArmed ? "24px" : "16px",
        paddingBottom: isArmed ? "20px" : "14px",
      }}
    >
      {/* Call bar */}
      {isLive && (
        <div
          className="call-bar"
          style={{
            background:
              alertPhase === "active"
                ? "rgba(248, 113, 113, 0.9)"
                : alertPhase === "countdown"
                  ? "rgba(251, 191, 36, 0.9)"
                  : "rgba(77, 143, 247, 0.9)",
          }}
        >
          <div className="call-bar-inner">
            <div className="call-bar-left">
              <div className="call-bar-dot" />
              <span className="call-bar-label">
                {alertPhase === "active"
                  ? "EMERGENCY ACTIVE"
                  : alertPhase === "countdown"
                    ? "ALERT TRIGGERED"
                    : "Hush Session"}
              </span>
            </div>
            <span className="call-bar-timer">{formatUptime(backendStats?.uptime ?? uptime)}</span>
          </div>
        </div>
      )}

      {/* Atmospheric overlay */}
      <div
        className="fixed inset-0 z-0 pointer-events-none transition-all duration-1000"
        style={{
          background: isAlertActive
            ? `radial-gradient(ellipse 70% 60% at 50% 40%, ${c}, 0.06) 0%, transparent 70%)`
            : "none",
        }}
      />

      <div
        className="orb orb-1"
        style={alertPhase === "active" ? { background: "rgba(248,113,113,0.04)" } : undefined}
      />
      <div className="orb orb-3" />

      <div className="max-w-lg w-full text-center relative z-10">
        {/* Sonar */}
        <div
          className="fade-up stagger-1 flex justify-center"
          style={{ marginBottom: !isArmed && alertPhase === "idle" ? "8px" : undefined }}
        >
          <div className="sonar-container">
            <div
              className="sonar-orbit sonar-orbit-1"
              style={{ borderColor: `${c}, ${isArmed ? 0.08 : 0.03})`, transition: "border-color 0.6s" }}
            />
            <div
              className="sonar-orbit sonar-orbit-2"
              style={{ borderColor: `${c}, ${isArmed ? 0.06 : 0.02})`, transition: "border-color 0.6s" }}
            />
            <div
              className="sonar-orbit sonar-orbit-3"
              style={{ borderColor: `${c}, ${isArmed ? 0.04 : 0.01})`, transition: "border-color 0.6s" }}
            />

            {(isArmed || isAlertActive) &&
              [0, 1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="sonar-ring"
                  style={{
                    borderColor: `${c}, ${alertPhase === "active" ? 0.5 : alertPhase === "countdown" ? 0.45 : 0.3})`,
                    animationDuration: alertPhase === "active" ? "1.2s" : alertPhase === "countdown" ? "2s" : "4s",
                    animationDelay: `${i * (alertPhase === "active" ? 0.24 : alertPhase === "countdown" ? 0.4 : 0.8)}s`,
                  }}
                />
              ))}

            <div
              className="sonar-halo"
              style={{ background: `radial-gradient(circle, ${c}, 0.15) 0%, transparent 70%)` }}
            />
            <div
              className="sonar-core"
              style={{
                background:
                  alertPhase === "countdown"
                    ? "var(--color-warning)"
                    : alertPhase === "active"
                      ? "var(--color-danger)"
                      : alertPhase === "cancelled"
                        ? "var(--color-text-muted)"
                        : isArmed
                          ? "var(--color-accent)"
                          : "var(--color-text-muted)",
                boxShadow: `0 0 20px ${c}, 0.5), 0 0 60px ${c}, 0.2), 0 0 100px ${c}, 0.1)`,
                transition: "background 0.4s",
              }}
            />
          </div>
        </div>

        {/* Status */}
        <div className="fade-up stagger-2 mb-2">
          <h1
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "12px",
              fontWeight: 800,
              letterSpacing: "0.3em",
              textTransform: "uppercase",
              color:
                alertPhase === "countdown"
                  ? "var(--color-warning)"
                  : alertPhase === "active"
                    ? "var(--color-danger)"
                    : alertPhase === "cancelled"
                      ? "var(--color-text-muted)"
                      : isArmed
                        ? "var(--color-accent)"
                        : "var(--color-text-muted)",
            }}
          >
            {alertPhase === "countdown"
              ? "ALERT TRIGGERED"
              : alertPhase === "active"
                ? "ALERT ACTIVE"
                : alertPhase === "cancelled"
                  ? "CANCELLED"
                  : isArmed
                    ? "ARMED"
                    : "DISARMED"}
          </h1>
        </div>

        {alertPhase === "countdown" && (
          <div className="mb-4">
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "56px",
                fontWeight: 600,
                color: "var(--color-warning)",
                animation: "countdownPulse 1s ease-in-out infinite",
                display: "inline-block",
                textShadow: "0 0 40px rgba(251, 191, 36, 0.3)",
              }}
            >
              {countdown}
            </span>
            <p className="text-xs text-text-muted mt-1">seconds to cancel</p>
          </div>
        )}

        {alertPhase === "active" && (
          <div className="mb-4">
            <p
              className="text-sm"
              style={{ color: "var(--color-danger)", animation: "alertFlash 2s ease-in-out infinite" }}
            >
              Watcher notification sent. Streaming latest location.
            </p>
          </div>
        )}

        {alertPhase === "idle" && (
          <>
            <p className="fade-up stagger-3 text-sm text-text-secondary mb-0.5">
              {isLive
                ? "Listening for your phrases. Zero recordings."
                : backendStatus === "error"
                  ? "Connection failed."
                  : isArmed
                    ? "Connecting..."
                    : "Hush Link is paused."}
            </p>
            {backendStatus === "error" && connectStep && (
              <p className="fade-up stagger-3 text-[11px] text-text-muted mb-4">{connectStep}</p>
            )}
            {runtimeWarning && (
              <p className="fade-up stagger-3 text-[11px] mb-4" style={{ color: "var(--color-warning)" }}>
                {runtimeWarning}
              </p>
            )}
          </>
        )}

        {!isAlertActive && alertPhase !== "cancelled" && !isLive && <div className="mb-4" />}

        {/* Waveform */}
        <div className="fade-up stagger-4 flex flex-col items-center mb-4">
          <div className="waveform" style={{ height: !isArmed && alertPhase === "idle" ? "44px" : "60px" }}>
            {hasRealAudio
              ? audioLevels.map((level, i) => (
                  <div
                    key={i}
                    className="wave-bar"
                    style={{
                      height: `${Math.max(3, level * 64)}px`,
                      background:
                        alertPhase === "countdown"
                          ? `rgba(251, 191, 36, ${0.25 + level * 0.5})`
                          : alertPhase === "active"
                            ? `rgba(248, 113, 113, ${0.25 + level * 0.5})`
                            : `rgba(77, 143, 247, ${0.2 + level * 0.5})`,
                      transition: "height 0.05s linear, background 0.6s",
                      animation: "none",
                    }}
                  />
                ))
              : simulatedBars.map((bar, i) => (
                  <div
                    key={i}
                    className={`wave-bar ${!isArmed ? "waveform-idle" : ""}`}
                    style={{
                      ["--max-h" as string]: `${isArmed ? bar.maxH : bar.maxH * 0.15}px`,
                      ["--duration" as string]: `${bar.duration}s`,
                      ["--delay" as string]: `${bar.delay}s`,
                      background:
                        alertPhase === "countdown"
                          ? "rgba(251, 191, 36, 0.45)"
                          : alertPhase === "active"
                            ? "rgba(248, 113, 113, 0.45)"
                            : undefined,
                    }}
                  />
                ))}
          </div>
          <div
            className="waveform-glow mt-1"
            style={{
              background:
                alertPhase === "countdown"
                  ? "linear-gradient(90deg, transparent, rgba(251,191,36,0.3) 30%, rgba(251,191,36,0.5) 50%, rgba(251,191,36,0.3) 70%, transparent)"
                  : alertPhase === "active"
                    ? "linear-gradient(90deg, transparent, rgba(248,113,113,0.3) 30%, rgba(248,113,113,0.5) 50%, rgba(248,113,113,0.3) 70%, transparent)"
                    : undefined,
            }}
          />
        </div>

        <div className="fade-up stagger-5 status-summary-grid" style={{ marginBottom: !isArmed && alertPhase === "idle" ? "12px" : "16px" }}>
          <div className="status-summary-card">
            <span className="status-summary-label">Server</span>
            <span
              className="status-summary-value"
              style={{ color: isLive ? "var(--color-accent)" : backendStatus === "error" ? "var(--color-danger)" : undefined }}
            >
              {serverSummary}
            </span>
          </div>
          <div className="status-summary-card">
            <span className="status-summary-label">Session</span>
            <span className="status-summary-value" style={{ color: nativeBackgroundActive ? "var(--color-accent)" : undefined }}>
              {sessionSummary}
            </span>
          </div>
          <div className="status-summary-card">
            <span className="status-summary-label">Alert</span>
            <span
              className="status-summary-value"
              style={{ color: alertPhase === "active" ? "var(--color-danger)" : ownerStatus?.state === "enabled" ? "var(--color-accent)" : undefined }}
            >
              {alertSummary}
            </span>
          </div>
          <div className="status-summary-card">
            <span className="status-summary-label">{nativeBackgroundSupported ? "Mic" : "Detection"}</span>
            <span
              className="status-summary-value"
              style={{ color: micSummary === "Granted" || micSummary === "Active" ? "var(--color-accent)" : undefined }}
            >
              {micSummary}
            </span>
          </div>
        </div>

        {/* Actions */}
        <div
          className="fade-up stagger-6 flex flex-col items-center w-full"
          style={{ gap: !isArmed && alertPhase === "idle" ? "8px" : "10px" }}
        >
          {alertPhase === "countdown" && (
            <button
              className="btn-danger w-full max-w-sm"
              onClick={handleCancel}
              style={{ fontSize: "15px", padding: "14px 16px" }}
            >
              Cancel Alert
            </button>
          )}
          {alertPhase === "active" && (
            <button className="btn-secondary w-full max-w-sm" onClick={handleStopAlert}>
              Stop Alert
            </button>
          )}
          {alertPhase === "idle" && (
            <>
              {!isArmed && (
                <p className="w-full max-w-sm px-1 text-[11px] leading-relaxed text-text-secondary">
                  When armed, Hush Link uses the microphone for live phrase detection. If location sharing is enabled,
                  alerts can share live location with the watcher link you control.
                </p>
              )}

              {/* Primary — prominent, easy to find */}
              <button
                className="btn-primary w-full max-w-sm"
                onClick={() => {
                  void handleArmToggle();
                }}
                style={{ fontSize: "16px", fontWeight: 600, padding: "14px 20px", letterSpacing: "0.04em" }}
              >
                {isArmed ? "Disarm" : "Arm Hush Link"}
              </button>

              {/* Secondary row */}
              <div className="flex gap-3 w-full max-w-sm">
                <button className="btn-secondary flex-1" onClick={() => setScreen("settings")}>
                  Settings
                </button>
                <a className="btn-secondary flex-1 text-center" href={watchUrl} target="_blank" rel="noreferrer">
                  Watcher Link
                </a>
              </div>

              {isArmed && pipSupported && !pipActive && (
                <button className="btn-secondary w-full max-w-sm" onClick={() => void handlePictureInPicture()}>
                  Open PiP Bubble
                </button>
              )}

              {nativeBackgroundSupported && microphonePermissionState === "denied" && (
                <button className="btn-secondary w-full max-w-sm" onClick={handleOpenAppSettings}>
                  Open App Info
                </button>
              )}

              {nativeBackgroundSupported && alertConfig.sendLocation && locationPermissionState !== "granted" && (
                <button
                  className="btn-secondary w-full max-w-sm"
                  onClick={() => {
                    if (locationPermissionState === "denied") {
                      handleOpenAppSettings();
                      return;
                    }

                    void handleEnableLocation();
                  }}
                >
                  {locationPermissionState === "denied" ? "Open Location Settings" : "Allow Location"}
                </button>
              )}

              {nativeBackgroundSupported && notificationPermissionState !== "granted" && (
                <button
                  className="btn-secondary w-full max-w-sm"
                  onClick={() => {
                    if (notificationPermissionState === "denied") {
                      handleOpenNotificationSettings();
                      return;
                    }

                    void handleEnableNotifications();
                  }}
                >
                  {notificationPermissionState === "denied" ? "Open Notification Settings" : "Allow Notifications"}
                </button>
              )}
            </>
          )}
        </div>

        <div className="fade-up stagger-6 w-full mx-auto mt-2.5">
          <button
            className="details-toggle"
            onClick={() => setShowSystemDetails((open) => !open)}
            aria-expanded={showSystemDetails}
            type="button"
          >
            <span>{showSystemDetails ? "Hide Details" : "Session Details"}</span>
            <span className="details-toggle-glyph">{showSystemDetails ? "−" : "+"}</span>
          </button>

          {showSystemDetails && (
            <div className="mt-2.5 flex flex-col gap-2.5">
              <div className="system-panel text-left">
                <div className="system-row">
                  <span className="system-label">Server</span>
                  <span
                    className="system-value"
                    style={{
                      color: isLive ? "var(--color-accent)" : backendStatus === "error" ? "var(--color-danger)" : undefined,
                    }}
                  >
                    {isLive ? "Connected" : backendStatus === "error" ? "Error" : "Disconnected"}
                  </span>
                </div>
                <div className="system-row">
                  <span className="system-label">Phrase detection</span>
                  <span className="system-value" style={{ color: isLive ? "var(--color-accent)" : undefined }}>
                    {isLive ? "Active" : "Inactive"}
                  </span>
                </div>
                {nativeBackgroundSupported && (
                  <div className="system-row">
                    <span className="system-label">Android session</span>
                    <span
                      className="system-value"
                      style={{ color: nativeBackgroundActive ? "var(--color-accent)" : undefined }}
                    >
                      {nativeBackgroundActive ? "Foreground service" : "Inactive"}
                    </span>
                  </div>
                )}
                {nativeBackgroundSupported && (
                  <div className="system-row">
                    <span className="system-label">Mic permission</span>
                    <span
                      className="system-value"
                      style={{ color: microphonePermissionState === "granted" ? "var(--color-accent)" : "var(--color-warning)" }}
                    >
                      {microphonePermissionState === "granted"
                        ? "Granted"
                        : microphonePermissionState === "prompt-with-rationale"
                          ? "Needs retry"
                          : microphonePermissionState === "denied"
                            ? "App info > Permissions"
                            : "Pending"}
                    </span>
                  </div>
                )}
                {nativeBackgroundSupported && (
                  <div className="system-row">
                    <span className="system-label">Location permission</span>
                    <span
                      className="system-value"
                      style={{ color: locationPermissionState === "granted" ? "var(--color-accent)" : undefined }}
                    >
                      {!alertConfig.sendLocation
                        ? "Off in settings"
                        : locationPermissionState === "granted"
                          ? "Granted"
                          : locationPermissionState === "prompt-with-rationale"
                            ? "Needs retry"
                            : locationPermissionState === "denied"
                              ? "Open settings"
                              : "Pending"}
                    </span>
                  </div>
                )}
                {nativeBackgroundSupported && (
                  <div className="system-row">
                    <span className="system-label">Notifications</span>
                    <span
                      className="system-value"
                      style={{ color: notificationPermissionState === "granted" ? "var(--color-accent)" : undefined }}
                    >
                      {notificationPermissionState === "granted"
                        ? "Granted"
                        : notificationPermissionState === "prompt-with-rationale"
                          ? "Needs retry"
                          : notificationPermissionState === "denied"
                            ? "Open settings"
                            : "Pending"}
                    </span>
                  </div>
                )}
                <div className="system-row">
                  <span className="system-label">Response time</span>
                  <span className="system-value">{backendStats ? `${backendStats.sttLatency}ms` : "—"}</span>
                </div>
                <div className="system-row">
                  <span className="system-label">Audio analyzed</span>
                  <span className="system-value">
                    {backendStats ? `${(backendStats.bytesProcessed / 1024).toFixed(0)} kB` : "0 kB"}
                  </span>
                </div>
                <div className="system-row">
                  <span className="system-label">Audio saved</span>
                  <span className="system-value" style={{ color: "var(--color-accent)" }}>
                    None
                  </span>
                </div>
                <div className="system-row">
                  <span className="system-label">Checks completed</span>
                  <span className="system-value">{backendStats?.chunks ?? totalChunksProcessed}</span>
                </div>
                <div className="system-row">
                  <span className="system-label">Watcher link</span>
                  <span className="system-value">{watchChannelToken ? "Ready" : "Missing"}</span>
                </div>
                <div className="system-row">
                  <span className="system-label">Alert state</span>
                  <span className="system-value">
                    {ownerStatus?.state === "enabled"
                      ? "Enabled"
                      : ownerStatus?.state === "enabling"
                        ? "Enabling"
                        : "Inactive"}
                  </span>
                </div>
                <div className="system-row">
                  <span className="system-label">Location sharing</span>
                  <span className="system-value">
                    {locationStatus === "ready"
                      ? ownerStatus?.state === "enabled"
                        ? "Live"
                        : "Ready"
                      : locationStatus === "requesting"
                        ? "Requesting"
                        : locationStatus === "denied"
                          ? "Denied"
                          : locationStatus === "unsupported"
                            ? "Unavailable"
                            : "Idle"}
                  </span>
                </div>
                <div className="system-row" style={{ borderBottom: "none" }}>
                  <span className="system-label">Uptime</span>
                  <span className="system-value" style={{ fontFamily: "var(--font-mono)" }}>
                    {formatUptime(backendStats?.uptime ?? uptime)}
                  </span>
                </div>
              </div>
              {nativeBackgroundSupported && !ignoringBatteryOptimizations && (
                <button className="btn-secondary w-full" onClick={handleOpenBatterySettings}>
                  Disable Battery Limits
                </button>
              )}
              {alertPhase === "idle" && (
                <button
                  className="btn-secondary w-full"
                  onClick={handleSimulateTrigger}
                  style={{ fontSize: "13px", padding: "11px", color: "var(--color-text-muted)" }}
                >
                  Simulate Phrase Detection
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
