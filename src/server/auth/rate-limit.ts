/**
 * Begränsar felaktiga inloggningsförsök per anslutning (IP-adress). Kontot spärras redan efter fem fel, men utan den här begränsningen kan någon
 * låsa ut en känd användare om och om igen, eller prova ett lösenord mot många konton.
 *
 * Fungerar bara när adressen är pålitlig, det vill säga bakom en omvänd proxy (Caddy, nginx, Cloudflare) som sätter `X-Forwarded-For`
 * och när `TRUST_PROXY=true` är satt. Annars kan en angripare själv skriva vilken adress som helst i rubriken, så då räknas inget per adress.
 * Räknaren ligger i serverns minne: den nollställs vid omstart och delas inte mellan flera servrar. Ett kompletterande skydd i proxyn rekommenderas.
 */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 20;

type Entry = { count: number; resetAt: number };

export class FailureLimiter {
  private readonly map = new Map<string, Entry>();
  constructor(private readonly max = LOGIN_MAX_FAILURES, private readonly windowMs = LOGIN_WINDOW_MS) {}

  /** Är den här adressen blockerad just nu? */
  isBlocked(key: string, now: number): boolean {
    const e = this.map.get(key);
    if (!e) return false;
    if (e.resetAt <= now) {
      this.map.delete(key);
      return false;
    }
    return e.count >= this.max;
  }

  /** Registrerar ett misslyckat försök. */
  recordFailure(key: string, now: number): void {
    const e = this.map.get(key);
    if (!e || e.resetAt <= now) this.map.set(key, { count: 1, resetAt: now + this.windowMs });
    else e.count++;
    if (this.map.size > 10_000) this.prune(now); // skydd mot minnesläcka
  }

  /** Lyckad inloggning nollställer inte andras räknare, men raderar adressens egen. */
  reset(key: string): void {
    this.map.delete(key);
  }

  /** Minuter kvar tills adressen släpps in igen (avrundat uppåt). */
  minutesLeft(key: string, now: number): number {
    const e = this.map.get(key);
    return e ? Math.max(1, Math.ceil((e.resetAt - now) / 60_000)) : 0;
  }

  private prune(now: number) {
    for (const [k, v] of this.map) if (v.resetAt <= now) this.map.delete(k);
  }
}

export const loginLimiter = new FailureLimiter();

/** Adressen att räkna på, eller null om den inte är pålitlig (ingen betrodd proxy). */
export function limiterKey(ip: string | null, env: Record<string, string | undefined> = process.env): string | null {
  if (env.TRUST_PROXY !== "true" || !ip) return null;
  return ip.slice(0, 64);
}
