import { isDevPreviewEnabled } from "@/server/dev-preview";

/**
 * Kräv tvåfaktor för alla administratörer (`REQUIRE_ADMIN_2FA=true`). En administratör utan tvåfaktor kan då bara nå sidan Mitt konto
 * (för att slå på den) tills den är påslagen. Gäller inte i lokalt förhandsvisningsläge.
 */
export function isAdminTwoFactorRequired(env: Record<string, string | undefined> = process.env): boolean {
  return env.REQUIRE_ADMIN_2FA === "true" && !isDevPreviewEnabled(env);
}

export const TWO_FACTOR_REQUIRED_MESSAGE = "Du måste slå på tvåfaktor under Mitt konto innan du kan använda adminpanelen.";
