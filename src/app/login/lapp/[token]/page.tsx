import { QrCode } from "lucide-react";
import type { Metadata } from "next";
import { Brand } from "@/components/layout/brand";
import { SubmitButton } from "@/components/ui/submit-button";
import { Card, CardContent } from "@/components/ui/card";
import { getDb } from "@/server/db";
import { peekLoginSlip } from "@/server/services/login-slips";
import { redeemLoginSlipAction } from "../actions";

export const metadata: Metadata = { title: "Logga in med lapp" };

/**
 * Sidan som öppnas när någon scannar sin personliga inloggningslapp. Att bara öppna länken loggar inte in:
 * personen måste trycka på knappen. Då kan inte en förhandsvisning av länken använda upp lappen.
 */
export default async function LoginSlipPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const who = await peekLoginSlip(getDb(), token);

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <Brand className="mb-8 justify-center" />
        <Card>
          <CardContent className="flex flex-col gap-4 p-6">
            {who ? (
              <>
                <h1 className="text-xl font-semibold">Hej {who.firstName}!</h1>
                <p className="text-sm text-ink-muted">Tryck på knappen för att logga in på den här telefonen. Lappen går bara att använda en gång.</p>
                <form action={redeemLoginSlipAction}>
                  <input type="hidden" name="token" value={token} />
                  <SubmitButton pendingText="Loggar in…" className="h-12 w-full text-base">Logga in</SubmitButton>
                </form>
                <p className="text-xs text-ink-muted">Är du inte {who.firstName}? Stäng sidan och lämna tillbaka lappen.</p>
              </>
            ) : (
              <div className="flex items-start gap-3">
                <QrCode className="mt-0.5 size-6 shrink-0 text-danger-700" aria-hidden />
                <div>
                  <h1 className="text-lg font-semibold">Lappen fungerar inte</h1>
                  <p className="mt-1 text-sm text-ink-muted">Den är redan använd, har gått ut eller har ersatts av en ny. Be Admin om en ny lapp.</p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
