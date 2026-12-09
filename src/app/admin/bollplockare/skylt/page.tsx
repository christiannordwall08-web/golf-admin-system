import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { PrintButton } from "@/components/ui/print-button";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { qrSvg } from "@/lib/qr";
import { ensureQrToken, qrUrl } from "@/modules/bollplockare/server/qr-token";
import { getSettings } from "@/modules/bollplockare/server/settings";
import { requireAdminArea } from "@/server/auth/current-user";
import { getAppOrigin } from "@/server/app-origin";
import { getDb } from "@/server/db";
import { rotateQrAction } from "../actions";

export const metadata: Metadata = { title: "Skylt med QR-kod" };

/** Skylten som skrivs ut och sätts upp på rangen. Bara skylten syns vid utskrift. */
export default async function SignPage({ searchParams }: { searchParams: Promise<{ ny?: string }> }) {
  await requireAdminArea();
  const sp = await searchParams;
  const db = getDb();
  const [{ token }, settings, origin] = await Promise.all([ensureQrToken(db), getSettings(db), getAppOrigin()]);
  const url = qrUrl(origin, token);
  const svg = qrSvg(url, { label: `QR-kod för ${settings.signName}` });
  return (
    <>
      <div className="print:hidden">
        <Link href="/admin/bollplockare/installningar" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Rangens inställningar</Link>
        <PageHeader
          title="Skylt med QR-kod"
          description="Skriv ut skylten och sätt upp den i bollplockarstugan, väl synlig. Alla bollplockare scannar samma kod."
          actions={<PrintButton>Skriv ut skylten</PrintButton>}
        />
        {sp.ny ? <Notice tone="success" className="mb-4">Koden är bytt. Den gamla skylten fungerar inte längre: skriv ut den här och byt ut den.</Notice> : null}
        <Notice tone="info" title="Så fungerar det" className="mb-6">
          <ol className="mt-1 list-decimal pl-5">
            <li>Skriv ut skylten och sätt upp den på rangen.</li>
            <li>Bollplockaren scannar koden med telefonens kamera, loggar in (varje scanning börjar med en ny inloggning) och trycker <b>Checka in</b>.</li>
            <li>När hen är klar scannar hen samma kod igen, loggar in, tar ett foto på färdig yta och checkar ut.</li>
          </ol>
          <p className="mt-2">Misstänker du att koden har spridits (till exempel att någon fotograferat den): byt kod nedan och skriv ut en ny skylt.</p>
        </Notice>
        <form action={rotateQrAction} className="mb-6">
          <ConfirmSubmitButton variant="secondary" confirmText="Byta koden? Den gamla skylten slutar fungera direkt och du måste skriva ut en ny." pendingText="Byter…">Byt kod</ConfirmSubmitButton>
        </form>
      </div>

      <section aria-label="Skylt" className="mx-auto flex max-w-xl flex-col items-center gap-4 rounded-2xl border-2 border-line bg-white p-8 text-center print:max-w-none print:border-0 print:p-0">
        <h2 className="text-4xl font-bold tracking-tight">{settings.signName}</h2>
        <p className="text-2xl font-semibold">Scanna för att checka in och ut</p>
        <div className="w-full max-w-[28rem] print:max-w-[22cm]" dangerouslySetInnerHTML={{ __html: svg }} />
        <p className="text-lg">Öppna kameran i telefonen och håll den mot koden.</p>
        <p className="text-sm text-ink-muted">Checka in när du kommer. Checka ut när alla bollar är plockade.</p>
        <p className="break-all text-xs text-ink-muted print:hidden">{url}</p>
      </section>
      <p className="mt-4 text-center text-xs text-ink-muted print:hidden">Adressen i koden kommer från APP_URL (eller från adressen du använder nu). Står den inte rätt: ställ in APP_URL på servern.</p>
    </>
  );
}
