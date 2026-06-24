/** @type {import('next').NextConfig} */

const isProd = process.env.NODE_ENV === "production";
// BACKEND_URL: server-side only — used for Next.js rewrites.
// In production: Railway URL. In dev: localhost.
// Note: NEXT_PUBLIC_* vars are client-side only; rewrites need a server var.
const BACKEND_URL =
  process.env.BACKEND_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  (isProd ? "https://lumare-project-production.up.railway.app" : "http://localhost:8000");

const nextConfig = {
  reactStrictMode: true,

  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.polygon.io" },
      { protocol: "https", hostname: "*.supabase.co" },
      { protocol: "https", hostname: "*.vercel.app" },
    ],
  },

  async rewrites() {
    // In production: route /api/* to the deployed Python backend
    // In development: route /api/* to localhost:8000
    // NOTE: Next.js-native /api/* routes (billing webhook, etc.) are handled
    // BEFORE this rewrite, so they won't be forwarded to the Python backend.
    const backendUrl = BACKEND_URL.replace(/\/$/, "");
    return [
      {
        source: "/api/:path*",
        destination: `${backendUrl}/api/:path*`,
        // Skip rewrite for Next.js API routes under /api/billing/
        missing: [
          { type: "header", key: "x-next-api-route" },
        ],
      },
      {
        source: "/ws/:path*",
        destination: `${backendUrl}/ws/:path*`,
      },
    ];
  },

  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://s3.tradingview.com https://*.tradingview.com",
              // In dev, lib/api.ts points WS_BASE at ws://localhost:8000 (the
              // local Python backend) — without whitelisting it here, the
              // browser silently blocks the price-stream socket and the trade
              // page hangs on "Waiting for price..." forever.
              `connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com https://api.polygon.io https://api.kraken.com https://*.railway.app wss://*.railway.app https://*.up.railway.app wss://*.up.railway.app https://*.tradingview.com${isProd ? "" : " ws://localhost:8000 http://localhost:8000"}`,
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.tradingview.com",
              "font-src 'self' https://fonts.gstatic.com https://*.tradingview.com",
              "frame-src https://js.stripe.com https://hooks.stripe.com https://*.tradingview.com https://tradingview-widget.com https://www.tradingview-widget.com",
              "img-src 'self' data: blob: https://*.tradingview.com",
            ].join("; "),
          },
        ],
      },
      // Stripe webhook requires raw body — disable body parsing for webhook route
      {
        source: "/api/billing/webhook",
        headers: [
          { key: "x-next-api-route", value: "1" },
        ],
      },
    ];
  },
};

export default nextConfig;
