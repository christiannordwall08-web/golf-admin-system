import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { addDaysToDateString, formatDateLong, localToInstant, stockholmDateOf } from "@/domain/time";
import { minorLateWorkWarning } from "@/modules/bollplockare/domain/minors";
import { getSettings, listOverrides } from "@/modules/bollplockare/server/settings";
import { requireAdminArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { removeOverrideAction, rotateQrAction } from "../actions";
import { OverrideForm, SettingsForm } from "../_components/forms";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Rangens inställningar" };

export default async function Page() {
  await requireAdminArea();
  const today = stockholmDateOf(new Date());
  const [settings, overrides] = await Promise.all([getSettings(getDb()), listOverrides(getDb(), addDaysToDateString(today, -90), addDaysToDateString(today, 365))]);
  // Ingen ålder finns i systemet: varningen gäller rangens tider (standard, helg och kommande avvikande dagar), inte enskilda personer.
  const lateWarning = minorLateWorkWarning([
    settings.defaultCloseTime,
    settings.weekendCloseTime,
    ...overrides.filter((o) => !o.isClosed && o.date >= today).map((o) => o.closeTime),
  ]);
  return (
    <>
      <PageHeader title="Rangens inställningar" description="Skylten med QR-koden, foto vid utcheckning, och när rangen stänger." />
      <Card className="mb-6">
        <CardHeader><CardTitle>Skylt med QR-kod</CardTitle><CardDescription>Bollplockarna scannar koden på skylten när de checkar in och ut. Det bevisar att de är på plats, utan att någon position används.</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Link href="/admin/bollplockare/skylt" className={buttonVariants({ variant: "primary" })}>Visa och skriv ut skylten</Link>
          <form action={rotateQrAction}>
            <ConfirmSubmitButton variant="secondary" confirmText="Byta koden? Den gamla skylten slutar fungera direkt och du måste skriva ut en ny." pendingText="Byter…">Byt kod</ConfirmSubmitButton>
          </form>
        </CardContent>
      </Card>
      {lateWarning ? (
        <Notice tone="warning" title="Minderåriga och sena tider" className="mb-6">
          {lateWarning.message} Systemet vet inte vem som är under 18 och stoppar inte incheckningen.
        </Notice>
      ) : null}
      <Card className="mb-6">
        <CardHeader><CardTitle>Foto och tider</CardTitle><CardDescription>Ändrar du stängningstiden ändras när bollplockarna kan checka in på alla kommande pass, och de får en notis.</CardDescription></CardHeader>
        <CardContent><SettingsForm settings={settings} /></CardContent>
      </Card>
      <Card className="mb-6">
        <CardHeader><CardTitle>Avvikande stängningstid eller stängd dag</CardTitle><CardDescription>Gäller bara det datumet. En stängd dag kan inte schemaläggas och går inte att klocka in på.</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-5">
          <OverrideForm />
          {overrides.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {overrides.map((o) => (
                <li key={o.date} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-40 font-medium first-letter:uppercase">{formatDateLong(localToInstant(o.date, "12:00"))}</span>
                  <span>{o.isClosed ? "Stängd dag" : `Stänger ${o.closeTime?.replace(":", ".")}`}</span>
                  {o.note ? <span className="text-ink-muted">{o.note}</span> : null}
                  <form action={removeOverrideAction} className="ml-auto"><input type="hidden" name="date" value={o.date} /><Button type="submit" variant="ghost" size="sm">Ta bort</Button></form>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-ink-muted">Inga avvikande dagar.</p>}
        </CardContent>
      </Card>
      <Notice tone="info" title="Integritet">Systemet följer aldrig var någon är: ingen GPS och ingen position sparas. Det som sparas är tider, namnet personen skrev som intyg och ett foto på färdig yta (inga personer). Fotona raderas efter lagringstiden ovan. Se docs/BOLLPLOCKARE-INCHECKNING.md och docs/PERSONALINFORMATION.md.</Notice>
    </>
  );
}
