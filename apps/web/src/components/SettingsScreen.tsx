"use client";

import { useState } from "react";
import { alertsClient } from "@/lib/alerts";
import { androidApkUrl, privacyPolicyUrl, supportPageUrl } from "@/lib/publicAppBaseUrl";
import { useVeilStore } from "@/lib/store";

export function SettingsScreen() {
  const {
    setScreen,
    duressPhrases,
    watchChannelToken,
    watchChannelOwnerSecret,
    alertEvents,
    totalChunksProcessed,
    destroyAllData,
  } =
    useVeilStore();
  const [destroying, setDestroying] = useState(false);
  const [destroyError, setDestroyError] = useState("");

  const handleDestroyAllData = async () => {
    if (destroying) {
      return;
    }

    if (!confirm("Destroy all local data and remove the linked watcher channel from the service? This cannot be undone.")) {
      return;
    }

    setDestroying(true);
    setDestroyError("");

    try {
      if (watchChannelToken && watchChannelOwnerSecret) {
        await alertsClient.deleteOwnerChannel(watchChannelToken, watchChannelOwnerSecret);
      }
      destroyAllData();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Delete failed";
      setDestroyError("Could not remove the linked watcher data right now. Keep the app online and try again.");
      console.error(message);
    } finally {
      setDestroying(false);
    }
  };

  return (
    <div
      className="screen overflow-y-auto"
      style={{
        paddingTop: "max(2.5vh, 16px)",
        paddingBottom: "max(2vh, 14px)",
      }}
    >
      <div className="max-w-[480px] w-full mx-auto px-5 sm:px-8">
        <h2
          className="fade-up stagger-1"
          style={{
            fontFamily: "var(--font-display)",
            fontStyle: "italic",
            fontSize: "clamp(28px, 7vw, 36px)",
            color: "var(--color-text)",
            marginBottom: "clamp(16px, 2.8vh, 24px)",
          }}
        >
          Settings
        </h2>

        {/* Status */}
        <section className="fade-up stagger-2" style={{ marginBottom: "clamp(18px, 3vh, 26px)" }}>
          <h3
            className="text-[11px] font-semibold tracking-[0.15em] uppercase"
            style={{ color: "var(--color-text-muted)", marginBottom: "12px" }}
          >
            Status
          </h3>
          <div
            style={{
              padding: "14px 16px",
              background: "var(--color-card)",
              border: "1px solid var(--color-border)",
              borderRadius: "10px",
            }}
          >
            <div className="flex flex-col" style={{ gap: "8px" }}>
              <StatRow label="Duress phrases" value={`${duressPhrases.length} configured`} />
              <StatRow label="Watcher link" value={watchChannelToken ? "Ready" : "Missing"} />
              <StatRow label="Alerts triggered" value={`${alertEvents.length} total`} />
            </div>
          </div>
        </section>

        {/* Privacy */}
        <section className="fade-up stagger-3" style={{ marginBottom: "clamp(18px, 3vh, 26px)" }}>
          <h3
            className="text-[11px] font-semibold tracking-[0.15em] uppercase"
            style={{ color: "var(--color-text-muted)", marginBottom: "12px" }}
          >
            Privacy
          </h3>
          <div
            style={{
              padding: "14px 16px",
              background: "var(--color-card)",
              border: "1px solid var(--color-border)",
              borderRadius: "10px",
              marginBottom: "12px",
            }}
          >
            <div className="flex flex-col" style={{ gap: "8px" }}>
              <StatRow label="Chunks processed" value={totalChunksProcessed.toLocaleString()} />
              <StatRow label="Audio stored" value="0 bytes" accent />
              <StatRow label="Ads / data sale" value="None" accent />
            </div>
          </div>
          <p className="text-[11px] text-text-muted leading-relaxed" style={{ padding: "0 2px" }}>
            Verifiable — the audio pipeline is open source and under 500 lines.
          </p>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "14px",
              marginTop: "12px",
              padding: "0 2px",
            }}
          >
            <a
              href={privacyPolicyUrl}
              rel="noreferrer"
              style={{
                color: "var(--color-accent)",
                fontSize: "12px",
                lineHeight: 1.5,
                textDecoration: "underline",
                textUnderlineOffset: "0.18em",
              }}
            >
              Read Privacy Policy
            </a>
            <a
              href={supportPageUrl}
              rel="noreferrer"
              style={{
                color: "var(--color-accent)",
                fontSize: "12px",
                lineHeight: 1.5,
                textDecoration: "underline",
                textUnderlineOffset: "0.18em",
              }}
            >
              Open Support
            </a>
            <a
              href={androidApkUrl}
              style={{
                color: "var(--color-accent)",
                fontSize: "12px",
                lineHeight: 1.5,
                textDecoration: "underline",
                textUnderlineOffset: "0.18em",
              }}
            >
              Get It on Google Play
            </a>
          </div>
        </section>

        {/* Manage */}
        <section className="fade-up stagger-4" style={{ marginBottom: "clamp(18px, 3vh, 26px)" }}>
          <h3
            className="text-[11px] font-semibold tracking-[0.15em] uppercase"
            style={{ color: "var(--color-text-muted)", marginBottom: "12px" }}
          >
            Manage
          </h3>
          <div className="flex flex-col">
            <NavRow label="Duress Phrases" onClick={() => setScreen("phrases")} />
            <NavRow label="Watcher Link" onClick={() => setScreen("share")} />
            <NavRow label="Alert Configuration" onClick={() => setScreen("configure")} last />
          </div>
        </section>

        {/* Danger zone */}
        <section className="fade-up stagger-5" style={{ marginBottom: "clamp(22px, 3.4vh, 32px)" }}>
          <h3
            className="text-[11px] font-semibold tracking-[0.15em] uppercase"
            style={{ color: "var(--color-danger)", marginBottom: "12px" }}
          >
            Danger Zone
          </h3>
          <button
            className="btn-danger w-full"
            onClick={() => {
              void handleDestroyAllData();
            }}
            disabled={destroying}
          >
            {destroying ? "Removing Data…" : "Destroy All Data"}
          </button>
          <p className="text-[11px] text-text-muted leading-relaxed" style={{ marginTop: "12px", padding: "0 2px" }}>
            Permanently deletes local phrases, watcher links, and settings, and removes the linked watcher channel from
            the official service when online.
          </p>
          {destroyError && (
            <p className="text-[11px] leading-relaxed" style={{ marginTop: "10px", color: "var(--color-warning)" }}>
              {destroyError}
            </p>
          )}
        </section>

        {/* Back */}
        <div className="fade-up stagger-6">
          <button className="btn-secondary w-full" onClick={() => setScreen("armed")}>
            Back to Main
          </button>
        </div>
      </div>
    </div>
  );
}

function StatRow({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs text-text-muted">{label}</span>
      <span
        className="text-xs font-medium"
        style={{
          fontFamily: "var(--font-mono)",
          color: accent ? "var(--color-accent)" : "var(--color-text-secondary)",
        }}
      >
        {value}
      </span>
    </div>
  );
}

function NavRow({ label, onClick, last }: { label: string; onClick: () => void; last?: boolean }) {
  return (
    <button
      className="w-full text-left flex items-center justify-between"
      style={{
        padding: "13px 2px",
        background: "none",
        border: "none",
        borderBottom: last ? "none" : "1px solid var(--color-border)",
        cursor: "pointer",
        color: "var(--color-text)",
        fontSize: "14px",
      }}
      onClick={onClick}
    >
      <span>{label}</span>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--color-text-muted)"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </button>
  );
}
