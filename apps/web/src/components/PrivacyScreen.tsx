"use client";

import { privacyPolicyUrl, supportPageUrl } from "@/lib/publicAppBaseUrl";
import { useVeilStore } from "@/lib/store";

const steps = [
  {
    title: "Live analysis",
    text: "Audio is used for real-time phrase analysis while Hush Link is armed.",
  },
  {
    title: "Short rolling buffer",
    text: "A small rolling buffer helps check what you said in real time, then is erased when done.",
  },
  {
    title: "Always connected",
    text: "While armed, a live encrypted connection detects your phrases instantly.",
  },
  {
    title: "Works in the background",
    text: "Stays active when you switch apps. Keep the tab visible for best results.",
  },
  {
    title: "Fully open source",
    text: "The entire codebase is public — no hidden code, no obfuscation.",
  },
];

export function PrivacyScreen() {
  const setScreen = useVeilStore((s) => s.setScreen);

  return (
    <div
      className="screen px-5 sm:px-8"
      style={{
        paddingTop: "max(2.5vh, 16px)",
        paddingBottom: "max(2vh, 14px)",
      }}
    >
      <div className="flex flex-col flex-1 w-full max-w-[480px] mx-auto">
        {/* Header */}
        <header className="fade-up stagger-1">
          <h2
            style={{
              fontFamily: "var(--font-display)",
              fontStyle: "italic",
              fontSize: "clamp(26px, 6.4vw, 34px)",
              fontWeight: 500,
              lineHeight: 1.1,
              color: "var(--color-text)",
              marginBottom: "8px",
            }}
          >
            How It Works
          </h2>
          <p
            style={{
              fontSize: "clamp(12px, 3.2vw, 14px)",
              color: "var(--color-text-secondary)",
              lineHeight: 1.45,
            }}
          >
            Real-time audio analysis with privacy-first defaults.
          </p>
        </header>

        {/* Content — vertically centered in remaining space */}
        <div
          className="flex-1 flex flex-col justify-center"
          style={{
            gap: "clamp(12px, 2.1vh, 18px)",
            padding: "clamp(12px, 2vh, 18px) 0",
          }}
        >
          {/* Data path */}
          <div
            className="fade-up stagger-2"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "10px",
              color: "var(--color-text-muted)",
              lineHeight: 1.9,
            }}
          >
            <div>
              <span style={{ color: "var(--color-text-secondary)" }}>voice</span>
              {" \u2192 encrypt \u2192 analyze \u2192 "}
              <span style={{ color: "var(--color-accent)" }}>discarded</span>
            </div>
            <div>
              <span style={{ color: "var(--color-text-secondary)" }}>phrases</span>
              {" \u2192 local + armed session \u2192 "}
              <span style={{ color: "var(--color-accent)" }}>match only</span>
            </div>
            <div>
              <span style={{ color: "var(--color-text-secondary)" }}>code</span>
              {" \u2192 "}
              <span style={{ color: "var(--color-accent)" }}>fully open source</span>
            </div>
          </div>

          {/* Steps */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "clamp(8px, 1.5vh, 12px)",
            }}
          >
            {steps.map((step, i) => (
              <div key={i} className={`fade-up stagger-${i + 3}`} style={{ display: "flex", gap: "10px" }}>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "10px",
                    color: "var(--color-accent)",
                    flexShrink: 0,
                    width: "18px",
                    lineHeight: "20px",
                  }}
                >
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div>
                  <h3
                    style={{
                      fontSize: "13px",
                      fontWeight: 600,
                      color: "var(--color-text)",
                      lineHeight: "18px",
                    }}
                  >
                    {step.title}
                  </h3>
                  <p
                    style={{
                      marginTop: "2px",
                      fontSize: "12px",
                      color: "var(--color-text-muted)",
                      lineHeight: 1.4,
                    }}
                  >
                    {step.text}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Buttons */}
        <div className="fade-up stagger-8 flex gap-3">
          <button className="btn-secondary flex-1" onClick={() => setScreen("welcome")}>
            Back
          </button>
          <button className="btn-primary flex-2" onClick={() => setScreen("phrases")}>
            I Understand
          </button>
        </div>
        <p
          className="fade-up stagger-8 text-center text-[11px] text-text-muted leading-relaxed"
          style={{ marginTop: "12px" }}
        >
          Full details:{" "}
          <a href={privacyPolicyUrl} rel="noreferrer" style={{ color: "var(--color-accent)" }}>
            Privacy Policy
          </a>
          {" · "}
          <a href={supportPageUrl} rel="noreferrer" style={{ color: "var(--color-accent)" }}>
            Support
          </a>
        </p>
      </div>
    </div>
  );
}
