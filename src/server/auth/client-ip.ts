/**
 * Klientens IP-adress bakom en omvänd proxy.
 *
 * Varje proxy lägger till adressen den fick anropet från SIST i `X-Forwarded-For`. Allt till vänster kan klienten ha skrivit själv.
 * Därför räknas adressen från HÖGER: med N betrodda proxyar (`TRUSTED_PROXY_COUNT`, standard 1) är klientens adress den N:te från höger.
 * Utan `TRUST_PROXY=true` är rubrikerna inte pålitliga och ingen adress returneras.
 */
export function trustedProxyCount(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseInt(env.TRUSTED_PROXY_COUNT ?? "", 10);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 1;
}

export function clientIpFromForwarded(
  forwardedFor: string | null | undefined,
  realIp: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (env.TRUST_PROXY !== "true") return null;
  const parts = (forwardedFor ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length > 0) {
    // Färre adresser än betrodda proxyar: ta den vänstraste som finns (aldrig en adress utanför listan).
    return parts[Math.max(0, parts.length - trustedProxyCount(env))].slice(0, 64);
  }
  const real = realIp?.trim();
  return real ? real.slice(0, 64) : null;
}

export function clientIpFromHeaders(h: Pick<Headers, "get">, env: Record<string, string | undefined> = process.env): string | null {
  return clientIpFromForwarded(h.get("x-forwarded-for"), h.get("x-real-ip"), env);
}
