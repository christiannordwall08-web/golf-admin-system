import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { getSettings } from "@/modules/bollplockare/server/settings";
import { requireEmployeeArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";

export const metadata: Metadata = { title: "Min profil" };

export default async function Page() {
  const { session, employee } = await requireEmployeeArea("BOLLPLOCKARE");
  const e = await getDb().employee.findUniqueOrThrow({ where: { id: employee.id }, select: { firstName: true, lastName: true, user: { select: { email: true } } } });
  const settings = await getSettings(getDb());
  return (
    <div className="mx-auto w-full max-w-xl">
      <PageHeader title="Min profil" description="Dina uppgifter och din integritet." />
      <Card className="mb-4"><CardContent className="grid gap-2 p-5 text-sm">
        <p><span className="text-ink-muted">Namn:</span> <b>{e.firstName} {e.lastName}</b></p>
        <p><span className="text-ink-muted">E-post (inloggning):</span> <b>{e.user?.email ?? session.user.email}</b></p>
        <p><span className="text-ink-muted">Arbetsplats:</span> <b>Bollplockare</b></p>
        <p className="text-xs text-ink-muted">Byte av namn eller e-post görs av admin. Din personliga kod får du av admin.</p>
      </CardContent></Card>
      <Card className="mb-4">
        <CardHeader><CardTitle>Byt lösenord</CardTitle><CardDescription>Din personliga kod är bara ett startlösenord. Välj ett eget.</CardDescription></CardHeader>
        <CardContent><ChangePasswordForm /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-brand-700" aria-hidden /> Din integritet</CardTitle><CardDescription>Så här hanteras dina uppgifter.</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          <p>Systemet <b>följer aldrig var du är</b>. Det finns ingen GPS och ingen position sparas. Du visar att du är på plats genom att scanna QR-koden på skylten när du checkar in och ut.</p>
          <p>Det som sparas är dina tider (in och ut), namnet du skrev som intyg, och ett foto på färdig yta som tas bort efter {settings.photoRetentionDays} dagar. Fotot ska inte visa personer.</p>
          <p>Bara admin ser tiderna och fotona. Admin kan alltid granska och rätta en tid, och en avvikelse är aldrig ett automatiskt löneavdrag.</p>
          <Notice tone="info" className="mt-2">Frågor om hur dina uppgifter används? Kontakta admin.</Notice>
          <Link href="/bollplockare/notiser" className="text-brand-700 hover:underline">Mina notiser →</Link>
        </CardContent>
      </Card>
    </div>
  );
}
