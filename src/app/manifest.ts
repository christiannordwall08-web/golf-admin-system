import type { MetadataRoute } from "next";

/**
 * Webbapp-manifest: gör att personalen kan lägga appen på hemskärmen och öppna den i helskärm utan webbläsarens verktygsfält.
 * Det ger en lugnare upplevelse, men en webbapp kan INTE följa positionen när telefonen är låst eller appen ligger i bakgrunden.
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
  };
}
