// Next.js settings for the MioDio portal.
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  // Cache Components: pages render a fast static shell and stream the rest.
  cacheComponents: true,
  partialPrefetching: true,
  // Never announce which framework we run (small security hygiene).
  poweredByHeader: false,
  // Server actions take up to 4 MB, so a Strategy Session notes file (3 MB
  // at most, src/lib/bots/notes-file.ts) can be uploaded. Vercel allows 4.5 MB.
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  // The signed-PDF fonts are read from disk on the server
  // (src/lib/agreements/pdf-design.ts), so every server route carries them.
  outputFileTracingIncludes: {
    "/**": ["./src/assets/fonts/Geist*.ttf"],
  },
  // The portal has no public home page: send visitors straight to sign-in.
  // (Done here instead of in a page so the browser gets a real 307 redirect.)
  async redirects() {
    return [{ source: "/", destination: "/sign-in", permanent: false }];
  },
  turbopack: {
    rules: {
      // Tailwind CSS runs on every stylesheet.
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
  // Security headers sent with every response. The Content Security Policy
  // itself is set per request in src/proxy.ts, because it carries a fresh nonce.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

// Adds language support; it reads src/i18n/request.ts.
export default createNextIntlPlugin()(nextConfig);
