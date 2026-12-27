"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  type Workplace,
  hasWorkplace,
  homeFor,
  homeForWorkplace,
  isNotificationOpenPath,
  isPathAllowedForContext,
  primaryCategory,
  safeInternalPath,
  workplaceFromSegment,
} from "@/domain/roles";
import { isScanPath, scanLoggedInPath } from "@/domain/scan";
import { SCAN_SESSION_MS } from "@/server/auth/constants";
import { authenticate, completeSecondFactor } from "@/server/auth/login";
import { limiterKey, loginLimiter } from "@/server/auth/rate-limit";
import { clearSessionCookie, readSessionToken, setSessionCookie } from "@/server/auth/session-cookie";
import { createSession, revokeSession } from "@/server/auth/session-store";
import { getDb } from "@/server/db";
import { isDevPreviewEnabled } from "@/server/dev-preview";

/** `email` skickas tillbaka så att fältet inte töms när React återställer formuläret. Aldrig lösenordet. */
export type LoginState = {
  error?: string;
  email?: string;
  /** Satt när lösenordet stämt och kontot kräver en tvåfaktorskod. Signerad och kortlivad, innehåller ingen hemlighet. */
  challenge?: string;
};

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
  audience: z.enum(["ADMIN", "EMPLOYEE"]),
  next: z.string().max(500).optional(),
  /** Anställd: golfshop | bollplockare | bada. Styr bara var man hamnar; anställningen kontrolleras ändå. */
  workplace: z.string().max(20).optional(),
});

const GENERIC_ERROR =
  "Felaktig e-postadress eller lösenord. Efter flera felaktiga försök spärras kontot tillfälligt.";

/** Klientens IP enligt proxyn framför appen. Pålitlig endast bakom en betrodd proxy (se docs/ARCHITECTURE.md). */
function clientIp(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip") || null;
}

const TWO_FACTOR_UNAVAILABLE =
  "Tvåfaktor är påslagen för kontot men servern saknar sin hemliga nyckel (APP_SECRET). Kontakta den som driftsätter systemet.";

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const submittedEmail = typeof formData.get("email") === "string" ? (formData.get("email") as string).slice(0, 254) : "";
  const challengeField = formData.get("challenge");
  const codeStep = typeof challengeField === "string" && challengeField.length > 0;
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    // Kodsteget har inget lösenord: lösenordet skickas aldrig vidare mellan stegen.
    password: codeStep ? "-" : formData.get("password"),
    audience: formData.get("audience"),
    next: formData.get("next") || undefined,
    workplace: formData.get("workplace") || undefined,
  });
  if (!parsed.success) return { error: "Fyll i e-postadress och lösenord.", email: submittedEmail };

  const db = getDb();
  const h = await headers();
  const ipAddress = clientIp(h);
  const { audience } = parsed.data;
  const workplace: Workplace | null = audience === "EMPLOYEE" ? workplaceFromSegment(parsed.data.workplace) : null;

  // Begränsning per anslutning (bara bakom en betrodd proxy, se rate-limit.ts).
  const key = limiterKey(ipAddress);
  const nowMs = Date.now();
  if (key && loginLimiter.isBlocked(key, nowMs)) {
    return { error: `För många felaktiga försök från den här anslutningen. Vänta ${loginLimiter.minutesLeft(key, nowMs)} minuter och försök igen.`, email: parsed.data.email };
  }

  let result;
  if (codeStep) {
    const code = typeof formData.get("code") === "string" ? (formData.get("code") as string).slice(0, 40) : "";
    result = await completeSecondFactor(db, { challenge: challengeField as string, code, ipAddress });
    if (!result.ok) {
      if (result.reason === "EXPIRED") return { error: "Inloggningen tog för lång tid. Skriv ditt lösenord igen.", email: parsed.data.email };
      if (result.reason === "TWO_FACTOR_UNAVAILABLE") return { error: TWO_FACTOR_UNAVAILABLE, email: parsed.data.email };
      if (result.reason === "LOCKED") return { error: "För många felaktiga försök. Kontot är spärrat en stund.", email: parsed.data.email };
      // Fel kod: stanna kvar i kodsteget (utmaningen gäller fortfarande).
      return { error: "Koden stämmer inte. Prova nästa kod från appen, eller en återställningskod.", email: parsed.data.email, challenge: challengeField as string };
    }
  } else {
    result = await authenticate(db, { email: parsed.data.email, password: parsed.data.password, audience, ipAddress });
    if (!result.ok && result.reason === "SECOND_FACTOR") return { email: parsed.data.email, challenge: result.challenge };
    if (!result.ok && result.reason === "TWO_FACTOR_UNAVAILABLE") return { error: TWO_FACTOR_UNAVAILABLE, email: parsed.data.email };
  }
  if (key) {
    if (!result.ok && (result.reason === "INVALID" || result.reason === "LOCKED")) loginLimiter.recordFailure(key, nowMs);
    else if (result.ok) loginLimiter.reset(key);
  }
  if (!result.ok) {
    if (result.reason === "WRONG_AUDIENCE") {
      return {
        error:
          audience === "ADMIN"
            ? "Det här kontot är inte administratör. Logga in som Anställd i stället."
            : "Det här kontot är inte registrerat som anställd. Logga in som Admin i stället.",
        email: parsed.data.email,
      };
    }
    return { error: GENERIC_ERROR, email: parsed.data.email };
  }

  const employments = await db.employee.findMany({
    where: { userId: result.user.id, status: "ACTIVE" },
    select: { category: true },
  });
  const categories = employments.map((e) => e.category);
  // Valet "var jobbar du" måste stämma med de verkliga anställningarna (annars inget konto-läckage, bara ett tydligt fel).
  if (workplace && !hasWorkplace(categories, workplace)) {
    return {
      error:
        workplace === "bada"
          ? "Det här kontot är inte anställt på båda ställena. Gå tillbaka och välj Golfshop eller Bollplockare."
          : `Det här kontot är inte anställt ${workplace === "golfshop" ? "i golfshopen" : "som bollplockare"}. Gå tillbaka och välj var du jobbar.`,
      email: parsed.data.email,
    };
  }

  // Inloggning från skyltens QR-kod är kortlivad: den blir en vanlig inloggning först när personen trycker Checka in.
  const fromScan = audience === "EMPLOYEE" && isScanPath(parsed.data.next);
  // Bara en inloggning i taget i den här webbläsaren: den förra (kanske någon annans) avslutas, med enhetens push.
  await revokeSession(db, await readSessionToken());
  const { token, expiresAt } = await createSession(db, result.user.id, result.context, {
    ipAddress,
    userAgent: h.get("user-agent"),
    lifetimeMs: fromScan ? SCAN_SESSION_MS : undefined,
  });
  await setSessionCookie(token, expiresAt);

  // Startsida efter inloggningstyp och val. `next` får bara vara en intern sökväg som hör till inloggningen.
  const home = workplace ? homeForWorkplace(workplace) : homeFor(result.context, primaryCategory(result.user.role, categories), categories);
  const next = safeInternalPath(parsed.data.next, home);
  // En pushnotis som öppnades utloggad (/notiser/<id>) får öppnas efter inloggningen: routen kontrollerar att notisen är ens egen.
  if (!isPathAllowedForContext(result.context, next) && !isNotificationOpenPath(next)) redirect(home);
  redirect(fromScan && isScanPath(next) ? scanLoggedInPath(next) : next);
}

export async function logoutAction(): Promise<void> {
  await revokeSession(getDb(), await readSessionToken());
  await clearSessionCookie();
  redirect(isDevPreviewEnabled() ? "/dev" : "/login");
}

