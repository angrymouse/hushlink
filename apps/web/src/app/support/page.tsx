import type { Metadata } from "next";

import { privacyPolicyUrl, publicAppBaseUrl, supportPageUrl } from "@/lib/publicAppBaseUrl";

const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() || process.env.NEXT_PUBLIC_PRIVACY_CONTACT_EMAIL?.trim();
const supportHref = supportEmail ? `mailto:${supportEmail}` : privacyPolicyUrl;
const supportLabel = supportEmail || "Privacy Policy";
const lastUpdated = "March 20, 2026";

export const metadata: Metadata = {
  title: "Support | Hush Link",
  description: "Setup help, permissions guidance, and deletion steps for Hush Link.",
  alternates: {
    canonical: supportPageUrl,
  },
};

const sections = [
  {
    title: "Setup",
    body: [
      "Create your phrases, copy your watcher link, choose your alert settings, and arm the app when you want live phrase detection.",
      "No account or login is required for the main app experience.",
    ],
  },
  {
    title: "Permissions",
    body: [
      "Microphone is required for live phrase detection while Hush Link is armed.",
      "Location is optional and only needed if you want alerts to include live location updates.",
      "Notifications are required on Android while armed so the foreground-service notification can stay visible.",
    ],
  },
  {
    title: "Troubleshooting",
    body: [
      "If the app does not arm, re-open Hush Link, confirm microphone permission, and on Android allow notifications and disable battery limits for best reliability.",
      "If location is missing, open your device settings and allow Location for Hush Link.",
      "If the watcher link is not updating, regenerate the link from Settings and share the new one with your trusted watcher.",
    ],
  },
  {
    title: "Delete Data",
    body: [
      "Use Settings → Destroy All Data to delete local phrases, settings, and the linked watcher channel from the official service when the app is online.",
      "Uninstalling the app removes the app bundle from your device. If you want the linked watcher channel removed as well, open the app first and use Destroy All Data while connected.",
    ],
  },
  {
    title: "Contact",
    body: [
      `For help with Hush Link, contact ${supportLabel}.`,
    ],
  },
] as const;

export default function SupportPage() {
  return (
    <main
      style={{
        minHeight: "100vh",
        background:
          "radial-gradient(circle at top, rgba(77, 143, 247, 0.12), transparent 34%), linear-gradient(180deg, #0a0b12 0%, #090a10 100%)",
        color: "var(--color-text)",
      }}
    >
      <div className="mx-auto w-full max-w-[820px] px-5 py-10 sm:px-8 sm:py-14">
        <div style={{ display: "grid", gap: "14px", marginBottom: "28px" }}>
          <p
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              letterSpacing: "0.16em",
              textTransform: "uppercase",
              color: "var(--color-accent)",
            }}
          >
            Support
          </p>
          <h1
            style={{
              fontFamily: "var(--font-display)",
              fontStyle: "italic",
              fontSize: "clamp(34px, 8vw, 52px)",
              lineHeight: 1,
            }}
          >
            Hush Link
          </h1>
          <p
            style={{
              maxWidth: "640px",
              fontSize: "15px",
              lineHeight: 1.65,
              color: "var(--color-text-secondary)",
            }}
          >
            Setup help, permissions guidance, and data deletion steps for the official Hush Link app.
          </p>
          <p style={{ fontSize: "12px", color: "var(--color-text-muted)" }}>Last updated {lastUpdated}</p>
        </div>

        <div style={{ display: "grid", gap: "16px" }}>
          {sections.map((section) => (
            <section
              key={section.title}
              style={{
                padding: "18px 18px 16px",
                background: "rgba(16, 18, 28, 0.92)",
                border: "1px solid var(--color-border)",
                borderRadius: "14px",
              }}
            >
              <h2
                style={{
                  marginBottom: "10px",
                  fontSize: "16px",
                  fontWeight: 600,
                  color: "var(--color-text)",
                }}
              >
                {section.title}
              </h2>
              <div style={{ display: "grid", gap: "10px" }}>
                {section.body.map((paragraph) => (
                  <p
                    key={paragraph}
                    style={{
                      fontSize: "14px",
                      lineHeight: 1.65,
                      color: "var(--color-text-secondary)",
                    }}
                  >
                    {section.title === "Contact" ? (
                      <>
                        For help with Hush Link, contact{" "}
                        <a href={supportHref} style={{ color: "var(--color-accent)" }}>
                          {supportLabel}
                        </a>
                        .
                      </>
                    ) : (
                      paragraph
                    )}
                  </p>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}
