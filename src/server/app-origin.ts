import { headers } from "next/headers";

/**
 * Sidans adress (till exempel https://golf.example.se), för adresser som ska stå utanför sidan, som QR-koden på skylten.
 * Miljövariabeln APP_URL går först i drift. I utveckling används alltid adressen från förfrågan, så att koden pekar på rätt port
 * även när APP_URL (från .env.example) säger något annat.
 */
export async function getAppOrigin(): Promise<string> {
  const fixed = process.env.APP_URL?.trim();
  if (process.env.NODE_ENV === "production" && fixed && /^https?:\/\/[^\s/]+/i.test(fixed)) return fixed.replace(/\/+$/, "");
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000").split(",")[0].trim();
  const proto = (h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https")).split(",")[0].trim();
  return `${proto === "http" || proto === "https" ? proto : "https"}://${host}`;
}
