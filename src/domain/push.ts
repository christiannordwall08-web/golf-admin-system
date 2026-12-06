/**
 * Webbpush: regler utan databas. Servern skickar bara till kända push-tjänster (Apple, Google, Mozilla, Microsoft), så att
 * en prenumeration aldrig kan användas för att få servern att anropa en godtycklig adress.
 */
export const PUSH_HOSTS: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && (url.port === "" || url.port === "443") && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/** Nycklarna från webbläsaren: p256dh är en publik nyckel (65 byte), auth en hemlighet (16 byte), båda base64url. */
export function isValidPushKeys(keys: { p256dh: string; auth: string }): boolean {
  const len = (s: string) => Buffer.from(s, "base64url").length;
  return B64URL.test(keys.p256dh) && B64URL.test(keys.auth) && len(keys.p256dh) === 65 && len(keys.auth) === 16;
}

/** Kort, ofarlig beskrivning av enheten ur webbläsarens user agent (sparas inte i sin helhet). */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Okänd enhet";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) || /CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  return browser && !(device === "iPhone" && browser === "Safari") ? `${browser} på ${device}` : device;
}

export type PushPayload = { title: string; body: string; url: string; tag: string };

/** Det som skickas till telefonen. Länken går via /notiser/{id} så att notisen markeras som läst när den öppnas. */
export function pushPayload(n: { id: string; title: string; body: string | null }): PushPayload {
  return { title: n.title.slice(0, 120), body: (n.body ?? "").slice(0, 240), url: `/notiser/${encodeURIComponent(n.id)}`, tag: n.id };
}

/** Notiser äldre än så här skickas inte som push (de hann bli inaktuella, t.ex. om servern varit nere). */
export const PUSH_MAX_AGE_MINUTES = 60;
