"use client";

import { isNativeBackgroundSessionAvailable } from "@/lib/nativeBackgroundSession";
import { useVeilStore } from "@/lib/store";
import { primeArmedMediaSession } from "@/lib/armedMedia";

export function ConfigureScreen() {
  const { alertConfig, updateAlertConfig, setScreen, finishSetup, completeSetup, isSetupComplete } = useVeilStore();
  const nativeBackgroundSupported = isNativeBackgroundSessionAvailable();

  const handleArm = async () => {
    if (isSetupComplete) {
      setScreen("settings");
      return;
    }

    if (nativeBackgroundSupported) {
      finishSetup();
      return;
    }

    await primeArmedMediaSession();
    completeSetup();
  };

  return (
    <div
      className="screen px-5 sm:px-8"
      style={{
        paddingTop: "max(2.5vh, 16px)",
        paddingBottom: "max(2vh, 14px)",
      }}
    >
      <div className="max-w-[480px] w-full mx-auto flex flex-col flex-1">
        {/* Header */}
        <div className="fade-up stagger-1" style={{ marginBottom: "clamp(16px, 2.8vh, 24px)" }}>
          <h2
            style={{
              fontFamily: "var(--font-display)",
              fontStyle: "italic",
              fontSize: "clamp(28px, 7vw, 34px)",
              color: "var(--color-text)",
              marginBottom: "10px",
            }}
          >
            Configure
          </h2>
          <p className="text-[13px] text-text-secondary leading-relaxed">
            What happens when a duress phrase is detected.
          </p>
        </div>

        {/* Settings */}
        <div
          className="flex-1 flex flex-col"
          style={{
            gap: "clamp(10px, 1.6vh, 14px)",
            marginBottom: "clamp(16px, 2.8vh, 24px)",
          }}
        >
          {/* Send Location */}
          <div
            className="fade-up stagger-2 flex items-center justify-between"
            style={{
              padding: "12px 14px",
              background: "var(--color-card)",
              border: "1px solid var(--color-border)",
              borderRadius: "10px",
            }}
          >
            <div>
              <p className="text-sm font-medium text-text">Send Live Location</p>
              <p className="text-xs text-text-muted mt-0.5">Share GPS with your watchers</p>
            </div>
            <button
              className={`toggle ${alertConfig.sendLocation ? "active" : ""}`}
              onClick={() => updateAlertConfig({ sendLocation: !alertConfig.sendLocation })}
            />
          </div>

          {/* Cancel Window */}
          <div
            className="fade-up stagger-3"
            style={{
              padding: "12px 14px",
              background: "var(--color-card)",
              border: "1px solid var(--color-border)",
              borderRadius: "10px",
            }}
          >
            <div className="flex items-center justify-between mb-3">
              <div>
                <p className="text-sm font-medium text-text">Cancel Window</p>
                <p className="text-xs text-text-muted mt-0.5">Time to cancel a false trigger</p>
              </div>
              <span
                className="text-sm font-semibold"
                style={{
                  fontFamily: "var(--font-mono)",
                  color: "var(--color-accent)",
                }}
              >
                {alertConfig.cancelWindowSeconds}s
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={60}
              step={5}
              value={alertConfig.cancelWindowSeconds}
              onChange={(e) =>
                updateAlertConfig({
                  cancelWindowSeconds: Number(e.target.value),
                })
              }
              className="w-full"
              style={{ accentColor: "var(--color-accent)" }}
            />
            <div className="flex justify-between mt-1">
              <span className="text-[10px] text-text-muted">5s</span>
              <span className="text-[10px] text-text-muted">60s</span>
            </div>
          </div>

          {/* Location Duration */}
          {alertConfig.sendLocation && (
            <div
              className="fade-up stagger-4"
              style={{
                padding: "12px 14px",
                background: "var(--color-card)",
                border: "1px solid var(--color-border)",
                borderRadius: "10px",
              }}
            >
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="text-sm font-medium text-text">Location Duration</p>
                  <p className="text-xs text-text-muted mt-0.5">How long to share after alert</p>
                </div>
                <span
                  className="text-sm font-semibold"
                  style={{
                    fontFamily: "var(--font-mono)",
                    color: "var(--color-accent)",
                  }}
                >
                  {alertConfig.locationDurationMinutes}m
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={60}
                step={5}
                value={alertConfig.locationDurationMinutes}
                onChange={(e) =>
                  updateAlertConfig({
                    locationDurationMinutes: Number(e.target.value),
                  })
                }
                className="w-full"
                style={{ accentColor: "var(--color-accent)" }}
              />
            </div>
          )}

          {/* Info */}
          <p className="fade-up stagger-5 text-[11px] text-text-muted leading-relaxed" style={{ padding: "0 2px" }}>
            Watchers receive a push notification and can see your live location when the alarm goes off.
          </p>
        </div>

        {/* Actions */}
        <div className="fade-up stagger-6 flex gap-3">
          <button className="btn-secondary flex-1" onClick={() => setScreen(isSetupComplete ? "settings" : "share")}>
            Back
          </button>
          <button
            className="btn-primary flex-2"
            onClick={() => {
              void handleArm();
            }}
          >
            {isSetupComplete ? "Save Changes" : nativeBackgroundSupported ? "Open Armed Screen" : "Arm Hush Link"}
          </button>
        </div>
      </div>
    </div>
  );
}
