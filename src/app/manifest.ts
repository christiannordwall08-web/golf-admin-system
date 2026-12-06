import type { MetadataRoute } from "next";

/**
 * Webbapp-manifest: gör att personalen kan lägga appen på hemskärmen och öppna den i helskärm utan webbläsarens verktygsfält.
 * Det ger en lugnare upplevelse. Appen använder ingen position: bollplockarna checkar in och ut genom att scanna QR-koden på skylten.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Golf Admin",
    short_name: "Golf Admin",
    description: "Schema, arbetstid och passbyten för golfanläggningens personal.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#235a3d",
    lang: "sv",
    // Golfflaggan i Golf Center Danderyds färger (grönt #31713D, rött #C83A30). Källa: src/app/icon.svg (ändra där och exportera om PNG-filerna).
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
