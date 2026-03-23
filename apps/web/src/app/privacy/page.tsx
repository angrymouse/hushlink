import type { Metadata } from "next";

import { privacyPolicyUrl, publicAppBaseUrl, supportPageUrl } from "@/lib/publicAppBaseUrl";

const privacyContactEmail = process.env.NEXT_PUBLIC_PRIVACY_CONTACT_EMAIL?.trim();
const privacyContactHref = privacyContactEmail ? `mailto:${privacyContactEmail}` : publicAppBaseUrl;
const privacyContactLabel = privacyContactEmail || publicAppBaseUrl.replace(/^https?:\/\//, "");
const lastUpdated = "March 20, 2026";

export const metadata: Metadata = {
  title: "Privacy Policy | Hush Link",
  description: "How Hush Link handles microphone, phrase, location, watcher, and alert data.",
  alternates: {
    canonical: privacyPolicyUrl,
  },
};

const sections = [
  {
    title: "What Hush Link Does",
    body: [
      "Hush Link is a personal safety app that listens for user-configured duress phrases while the app is armed. When a configured phrase is detected, Hush Link can notify watchers and share live location updates.",
      "This privacy policy describes the official Hush Link app and service.",
    ],
  },
  {
    title: "Information We Handle",
    body: [
      "Microphone audio while the app is armed for live phrase analysis.",
      "Configured duress phrases and local app settings.",
      "Location data when location sharing is enabled and an alert or live sharing session is active.",
      "Watcher-link and alert-delivery data needed to notify the people you choose to trust.",
      "Operational data needed to keep the app connected and deliver alerts.",
    ],
  },
  {
    title: "How We Use Information",
    body: [
      "To detect configured duress phrases during an armed session.",
      "To establish and maintain the live connection between the app and the Hush Link backend.",
      "To activate alerts, notify watchers, and show current alert status and location when you choose to share it.",
      "To operate, secure, and troubleshoot the service.",
    ],
  },
  {
    title: "Storage And Retention",
    body: [
      "On your device, Hush Link stores configured phrases, watcher-channel identifiers, and app settings until you remove them, clear app data, uninstall the app, or use the in-app destroy/reset controls.",
      "During live analysis, the backend keeps a short rolling audio buffer in memory. Raw audio recordings are not intended to be retained as part of normal operation of the official Hush Link service.",
      "Limited operational and alert-delivery records may be kept only as needed to keep watcher links working and show current or recent alert state.",
    ],
  },
  {
    title: "Sharing And Service Providers",
    body: [
      "Hush Link shares alert status and location information with the watchers you authorize through your watcher link.",
      "Hush Link may use service providers that help us run the app, operate live analysis, and deliver alerts.",
      "Hush Link does not sell personal data.",
    ],
  },
  {
    title: "Your Choices",
    body: [
      "You can choose whether to enable location sharing.",
      "You can disarm the app at any time to stop live listening.",
      "You can remove phrases, regenerate watcher links, revoke app permissions in your device settings, or delete local app data.",
      "The Settings screen includes a Destroy All Data action that also removes the linked watcher channel from the official service when the app can reach the network.",
    ],
  },
  {
    title: "Support And Deletion",
    body: [
      `For setup help, permissions guidance, and deletion steps, visit ${supportPageUrl}.`,
    ],
  },
  {
    title: "Security",
    body: [
      "Hush Link is designed to transmit data using encrypted network connections and to limit access to sensitive data to the minimum needed to operate the service.",
    ],
  },
  {
    title: "Contact",
    body: [
      `If you have privacy questions about Hush Link, contact ${privacyContactLabel}.`,
    ],
  },
] as const;

export default function PrivacyPolicyPage() {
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
        <div
          style={{
            display: "grid",
            gap: "14px",
            marginBottom: "28px",
          }}
        >
          <p
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              letterSpacing: "0.16em",
              textTransform: "uppercase",
              color: "var(--color-accent)",
            }}
          >
            Privacy Policy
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
            This page explains how Hush Link handles microphone, phrase, location, watcher, and alert data.
          </p>
          <p
            style={{
              fontSize: "12px",
              color: "var(--color-text-muted)",
            }}
          >
            Last updated {lastUpdated}
          </p>
        </div>

        <div
          style={{
            display: "grid",
            gap: "16px",
          }}
        >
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
                    {section.title === "Contact" && paragraph.includes(privacyContactLabel) ? (
                      <>
                        If you have privacy questions about Hush Link, contact{" "}
                        <a href={privacyContactHref} style={{ color: "var(--color-accent)" }}>
                          {privacyContactLabel}
                        </a>
                        .
                      </>
                    ) : section.title === "Support And Deletion" ? (
                      <>
                        For setup help, permissions guidance, and deletion steps, visit{" "}
                        <a href={supportPageUrl} style={{ color: "var(--color-accent)" }}>
                          {supportPageUrl.replace(/^https?:\/\//, "")}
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
