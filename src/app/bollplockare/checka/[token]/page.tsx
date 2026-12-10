import { QrCode } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { autoCloseForgottenEntries } from "@/modules/bollplockare/server/forgotten";
import { getPanelState } from "@/modules/bollplockare/server/panel";
import { verifyQrToken } from "@/modules/bollplockare/server/qr-token";
import { getSessionUser } from "@/server/auth/current-user";
import { toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { BAD_CODE_MESSAGE } from "@/modules/bollplockare/server/clock";
import { scanLoginUrl } from "@/app/login/skanna/scan-entry";
import { ClockPanel } from "../../_components/clock-panel";

export const metadata: Metadata = { title: "Checka in och ut" };

/**
 * Sidan som öppnas när bollplockaren scannar QR-koden på skylten. Koden i adressen säger att personen står vid skylten, inloggningen säger vem det är.
 * Är man inte inloggad går man via inloggningen och kommer tillbaka hit. Samma sida används för in- och utcheckning: den visar det som gäller just nu.
 */
export default async function ScanPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const here = `/bollplockare/checka/${encodeURIComponent(token)}`;
  const session = await getSessionUser();
  if (!session || session.context !== "EMPLOYEE") redirect(scanLoginUrl(here));
  if (!session.user.employments.some((e) => e.category === "BOLLPLOCKARE")) redirect("/");
  const db = getDb();
  if (!(await verifyQrToken(db, token))) {
    return (
      <div className="mx-auto w-full max-w-xl">
        <PageHeader title="Koden stämmer inte" description="Det går inte att checka in med den här koden." />
        <Card>
          <CardContent className="flex items-start gap-3 p-5 text-sm">
            <QrCode className="mt-0.5 size-6 shrink-0 text-danger-700" aria-hidden />
            <p>{BAD_CODE_MESSAGE}</p>
          </CardContent>
        </Card>
      </div>
    );
  }
  const now = new Date();
  const employee = session.user.employments.find((e) => e.category === "BOLLPLOCKARE")!;
  await autoCloseForgottenEntries(db, now, { employeeId: employee.id });
  const panel = await getPanelState(db, toActor(session), now);
  // Scanning-inloggningen är kortlivad. Panelen behöver veta när den går ut, så att den inte räknar ner till en incheckning som
  // personen ändå inte hinner göra utan att logga in igen.
  const current = await db.session.findUnique({ where: { id: session.sessionId }, select: { expiresAt: true } });
  return (
    <div className="mx-auto w-full max-w-xl">
      <PageHeader title={`Hej ${panel.firstName}!`} description="Checka in och ut" />
      <ClockPanel initial={panel} token={token} sessionExpiresAt={current?.expiresAt.toISOString()} />
    </div>
  );
}
