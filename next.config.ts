import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Kamera behövs för dagsavslut och för bollplockarnas foto vid utcheckning. Plats används inte.
  { key: "Permissions-Policy", value: "camera=(self), geolocation=(), microphone=()" },
];

const isProd = process.env.NODE_ENV === "production";

/**
 * Innehållspolicy (CSP) och HSTS gäller bara i drift. I utveckling skulle de stoppa Next.js hot reload.
 *  - Skript och stilar: Next.js lägger in små inline-skript och stilar för att starta sidan (ingen nonce används), därför 'unsafe-inline'.
 *    Allt annat hämtas bara från den egna adressen.
 *  - Bilder: den egna adressen, data:/blob: (förhandsvisning av foton).
 *  - Inga främmande skript, ramar eller formulärmål. Sidan kan inte läggas i en ram på en annan sida.
 *  - HSTS: webbläsaren använder bara https mot adressen (ignoreras av webbläsaren på vanlig http, t.ex. localhost).
 */
const productionHeaders = isProd
  ? [
      {
        key: "Content-Security-Policy",
        value: [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          "connect-src 'self'",
          "worker-src 'self' blob:",
          "manifest-src 'self'",
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "object-src 'none'",
        ].join("; "),
      },
      { key: "Strict-Transport-Security", value: "max-age=15552000; includeSubDomains" },
    ]
  : [];

const nextConfig: NextConfig = {
  // Medvetet AV: all personal-, schema- och lönedata är per användare och måste alltid
  // vara färsk. Alla sidor renderas dynamiskt vid varje anrop. Se docs/ARCHITECTURE.md.
  cacheComponents: false,
  // Pakets med inbyggda binärer ska inte buntas av Turbopack.
  serverExternalPackages: ["@node-rs/argon2", "pg"],
  poweredByHeader: false,
  // Bara i utveckling: låter en telefon på samma wifi prova appen via datorns nätverksadress.
  // Ställ in DEV_ORIGINS=<datorns IP> när du startar (t.ex. DEV_ORIGINS=192.168.1.20 npm run preview). Gör inget i drift.
  allowedDevOrigins: isProd ? [] : (process.env.DEV_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  // Dagsavslut skickar en bild (högst 10 MB) via en Server Action. Standardgränsen är 1 MB.
  experimental: { serverActions: { bodySizeLimit: "12mb" } },
  async headers() {
    return [{ source: "/:path*", headers: [...securityHeaders, ...productionHeaders] }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
