"use client";

import { androidApkUrl } from "@/lib/publicAppBaseUrl";
import { useVeilStore } from "@/lib/store";

export function WelcomeScreen() {
  const setScreen = useVeilStore((s) => s.setScreen);

  return (
    <div
      className="screen items-center justify-between px-5 sm:px-8"
      style={{
        paddingTop: "max(5vh, 26px)",
        paddingBottom: "max(2.5vh, 14px)",
      }}
    >
      {/* Main content */}
      <div className="flex-1 flex flex-col items-center justify-center w-full max-w-[400px] mx-auto relative z-10">
        <h1
          className="fade-up stagger-1"
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "clamp(42px, 8.4vw, 60px)",
            fontWeight: 600,
            letterSpacing: "0.05em",
            lineHeight: 1,
            color: "var(--color-text)",
            marginBottom: "16px",
          }}
        >
          Hush Link
        </h1>

        <p
          className="fade-up stagger-2 text-center"
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "clamp(15px, 3.3vw, 18px)",
            fontWeight: 400,
            color: "var(--color-text-secondary)",
            lineHeight: 1.45,
            marginBottom: "24px",
            maxWidth: "328px",
          }}
        >
          Set a few secret phrases. If your phone hears one, it silently alerts your contacts and shares your location.
          No recordings. No traces.
        </p>

        <div className="fade-up stagger-3 w-full" style={{ maxWidth: "320px" }}>
          <button
            className="btn-primary w-full"
            onClick={() => setScreen("privacy")}
            style={{ padding: "14px 24px", fontSize: "15px" }}
          >
            Get Started
          </button>
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              marginTop: "14px",
            }}
          >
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
        </div>
      </div>

      {/* Footer */}
      <div className="fade-up stagger-4 relative z-10 pt-4">
        <p
          className="text-center"
          style={{
            fontSize: "12px",
            color: "var(--color-text-muted)",
            lineHeight: 1.6,
          }}
        >
          Private by default &middot; Silent trigger &middot; Open source
        </p>
      </div>
    </div>
  );
}
