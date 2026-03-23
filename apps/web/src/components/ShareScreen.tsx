"use client";

import { useEffect, useMemo, useState } from "react";
import { buildWatchUrl } from "@/lib/alerts";
import { useVeilStore } from "@/lib/store";

export function ShareScreen() {
  const { watchChannelToken, ensureWatchChannel, regenerateWatchChannel, setScreen, isSetupComplete } = useVeilStore();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const shareUrl = useMemo(() => buildWatchUrl(watchChannelToken), [watchChannelToken]);
  const backScreen = isSetupComplete ? "settings" : "phrases";
  const nextScreen = isSetupComplete ? "settings" : "configure";
  const nextLabel = isSetupComplete ? "Done" : "Continue";

  useEffect(() => {
    ensureWatchChannel();
  }, [ensureWatchChannel]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyState("copied");
      setTimeout(() => setCopyState("idle"), 2000);
    } catch {
      setCopyState("failed");
    }
  };

  const handleNativeShare = async () => {
    if (!navigator.share) {
      await handleCopy();
      return;
    }

    try {
      await navigator.share({
        title: "Hush watcher link",
        text: "Install Hush Watch and allow notifications so you are alerted if I trigger an alert.",
        url: shareUrl,
      });
    } catch {
      // Ignore cancellations.
    }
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
            Watcher Link
          </h2>
          <p className="text-[13px] text-text-secondary leading-relaxed">
            Share this link with people who should be notified. They install the watcher app and receive alerts with
            your location.
          </p>
        </div>

        {/* Link + actions */}
        <div className="flex-1">
          <div className="fade-up stagger-2" style={{ marginBottom: "clamp(12px, 2vh, 18px)" }}>
            {/* URL display */}
            <div
              style={{
                padding: "11px 12px",
                background: "var(--color-surface)",
                border: "1px solid var(--color-border)",
                borderRadius: "10px",
                marginBottom: "10px",
              }}
            >
              <p className="text-xs text-text break-all" style={{ fontFamily: "var(--font-mono)", lineHeight: 1.5 }}>
                {shareUrl}
              </p>
            </div>

            {/* Action buttons */}
            <div className="flex gap-2.5" style={{ marginBottom: "8px" }}>
              <button className="btn-primary flex-1" onClick={handleCopy}>
                {copyState === "copied" ? "Copied" : "Copy Link"}
              </button>
              <button className="btn-secondary flex-1" onClick={handleNativeShare}>
                Share
              </button>
            </div>

            <button
              className="btn-secondary w-full"
              onClick={() => {
                regenerateWatchChannel();
                setCopyState("idle");
              }}
              style={{ fontSize: "13px", color: "var(--color-text-muted)" }}
            >
              Regenerate Link
            </button>

            {copyState === "failed" && (
              <p className="text-[11px] text-warning mt-3">Copy failed. Select the link manually and share it.</p>
            )}
          </div>

          {/* Info — mono data path style */}
          <div
            className="fade-up stagger-3"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "10px",
              color: "var(--color-text-muted)",
              lineHeight: 1.8,
            }}
          >
            <div>
              <span style={{ color: "var(--color-text-secondary)" }}>watcher</span>
              {" \u2192 install PWA \u2192 allow notifications"}
            </div>
            <div>
              <span style={{ color: "var(--color-text-secondary)" }}>on alert</span>
              {" \u2192 push notification \u2192 "}
              <span style={{ color: "var(--color-accent)" }}>live GPS</span>
            </div>
            <div>
              <span style={{ color: "var(--color-text-secondary)" }}>regenerate</span>
              {" \u2192 old link "}
              <span style={{ color: "var(--color-danger)" }}>invalidated</span>
            </div>
          </div>
        </div>

        {/* Navigation */}
        <div className="fade-up stagger-4 flex gap-3" style={{ marginTop: "clamp(14px, 2.5vh, 22px)" }}>
          <button className="btn-secondary flex-1" onClick={() => setScreen(backScreen)}>
            Back
          </button>
          <button className="btn-primary flex-2" onClick={() => setScreen(nextScreen)}>
            {nextLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
