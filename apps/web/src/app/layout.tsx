import type { Metadata, Viewport } from "next";
import { PWARegistrar } from "@/components/PWARegistrar";
import "./globals.css";

const publicAppBaseUrl = process.env.NEXT_PUBLIC_APP_BASE_URL?.trim() || "https://hushlink.tech";

export const metadata: Metadata = {
  title: "Hush Link — Silent Emergency Alert",
  description: "Personal safety with live phrase alerts, watcher links, and optional location sharing.",
  metadataBase: new URL(publicAppBaseUrl),
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  },
  openGraph: {
    title: "Hush Link — Silent Emergency Alert",
    description: "Personal safety with live phrase alerts, watcher links, and optional location sharing.",
    images: [{ url: "/og-banner.png", width: 1408, height: 768 }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Hush Link — Silent Emergency Alert",
    description: "Live phrase alerts, watcher links, and optional location sharing.",
    images: ["/og-banner.png"],
  },
  applicationName: "Hush Link",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Hush Link",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <link
          href="https://api.fontshare.com/v2/css?f[]=clash-display@200,300,400,500,600,700&f[]=satoshi@300,400,500,700,900&f[]=jetbrains-mono@400,500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-full">
        <PWARegistrar />
        {children}
      </body>
    </html>
  );
}
