import path from "node:path";
import type { NextConfig } from "next";

const backendTarget = (
  process.env.VEIL_SERVER_PROXY_TARGET?.trim()
  || process.env.NEXT_PUBLIC_SERVER_BASE_URL?.trim()
  || "http://127.0.0.1:4000"
).replace(/\/$/, "");
const isStaticExport = process.env.VEIL_STATIC_EXPORT === "1";

const nextConfig: NextConfig = {
  output: isStaticExport ? "export" : undefined,
  turbopack: {
    root: path.resolve(process.cwd(), "../.."),
  },
  ...(isStaticExport
    ? {}
    : {
        async rewrites() {
          return [
            {
              source: "/alerts/:path*",
              destination: `${backendTarget}/alerts/:path*`,
            },
            {
              source: "/webrtc/:path*",
              destination: `${backendTarget}/webrtc/:path*`,
            },
            {
              source: "/stt/:path*",
              destination: `${backendTarget}/stt/:path*`,
            },
          ];
        },
      }),
};

export default nextConfig;
