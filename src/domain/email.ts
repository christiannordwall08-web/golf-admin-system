/**
 * Mejl om notiser: regler och text utan databas och utan nätverk.
 *
 * Bara de notistyper som står i EMAIL_NOTIFICATION_TYPES mejlas. Mejlet säger bara att något hänt och länkar till systemet:
 * själva passens tider och platser står aldrig i mejlet (mejl kan vidarebefordras och ligger kvar i brevlådor). Man måste logga in för att se dem.
 */
import type { NotificationType } from "@/generated/prisma/enums";

/** Idag: när Admin publicerat ett nytt schema. Fler typer läggs till här, uttryckligen, aldrig automatiskt. */
export const EMAIL_NOTIFICATION_TYPES: readonly NotificationType[] = ["SCHEDULE_PUBLISHED"];

/** Notiser äldre än så här mejlas inte (de hann bli inaktuella, t.ex. om mejl varit avstängt eller servern nere). */
export const EMAIL_MAX_AGE_HOURS = 24;

export type EmailMessage = { subject: string; text: string; html: string };

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Ett enkelt, tydligt mejl. `url` är en hel adress till systemet (APP_URL + /notiser/id) och kräver inloggning. */
export function buildNotificationEmail(input: { firstName: string | null; title: string; body: string | null; url: string }): EmailMessage {
  const subject = input.title.replace(/[\r\n]+/g, " ").slice(0, 150);
  const hello = input.firstName ? `Hej ${input.firstName},` : "Hej,";
  const lines = [hello, "", input.title, ...(input.body ? [input.body] : []), "", `Öppna Golf Admin och logga in för att se det: ${input.url}`, "", "Det här mejlet visar inte vilka tider du jobbar. Det ser du när du loggat in."];
  const text = lines.join("\n");
  const html = [
    `<p>${escapeHtml(hello)}</p>`,
    `<p><strong>${escapeHtml(input.title)}</strong>${input.body ? `<br>${escapeHtml(input.body)}` : ""}</p>`,
    `<p><a href="${escapeHtml(input.url)}">Öppna Golf Admin</a> och logga in för att se det.</p>`,
    `<p style="color:#666;font-size:13px">Det här mejlet visar inte vilka tider du jobbar. Det ser du när du loggat in.</p>`,
  ].join("\n");
  return { subject, text, html };
}

/** Enkel kontroll av avsändaradress i formen `namn@domän.se` eller `Namn <namn@domän.se>`. */
export function isValidSender(from: string): boolean {
  return /^(?:[^<>"\r\n]{1,80}\s)?<?[^\s<>@"]+@[^\s<>@"]+\.[^\s<>@"]{2,}>?$/.test(from.trim()) && !/[\r\n]/.test(from);
}
