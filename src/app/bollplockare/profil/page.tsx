import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { PushSettings } from "@/components/account/push-settings";
import { pushConfig } from "@/server/services/push";
import { ProfileCard } from "@/components/account/profile-card";
import { getMyProfile } from "@/server/services/profile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { getSettings } from "@/modules/bollplockare/server/settings";
import { requireEmployeeArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";

export const metadata: Metadata = { title: "Min profil" };

export default async function Page() {
  const { session, employee } = await requireEmployeeArea("BOLLPLOCKARE");
  const profile = await getMyProfile(getDb(), session.user.id);
  const e = await getDb().employee.findUniqueOrThrow({ where: { id: employee.id }, select: { firstName: true, lastName: true, user: { select: { email: true } } } });
  const settings = await getSettings(getDb());
  return (
    <div className="mx-auto w-full max-w-xl">
      <PageHeader title="Min profil" description="Dina uppgifter och din integritet." />
      <Card className="mb-4">
        <CardHeader><CardTitle>Profil</CardTitle><CardDescription>Bild och kontaktuppgifter. Namn och e-post för inloggning ändras av Admin.</CardDescription></CardHeader>
        <CardContent><ProfileCard name={session.user.displayName} avatarUrl={profile.avatarUrl} contact={profile.hasEmployee ? profile : null} /></CardContent>
      </Card>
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
      <Card className="mb-4">
        <CardHeader><CardTitle>Notiser i telefonen</CardTitle><CardDescription>Få en pushnotis när något händer som rör dig. Slås på per enhet.</CardDescription></CardHeader>
        <CardContent><PushSettings publicKey={pushConfig()?.publicKey ?? null} /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-brand-700" aria-hidden /> Din integritet</CardTitle><CardDescription>Så här hanteras dina uppgifter.</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          <p>Systemet <b>följer aldrig var du är</b>. Det finns ingen GPS och ingen position sparas. Du visar att du är på plats genom att scanna QR-koden på skylten när du checkar in och ut.</p>
          <p>Det som sparas är dina tider (in och ut), namnet du skrev som intyg, och ett foto på färdig yta som tas bort efter {settings.photoRetentionDays} dagar. Fotot ska inte visa personer.</p>
          <p>Admin ser dina tider och fotona; fotot kan bara Admin och du själv öppna. Golfshopens personal som arbetar samma dag ser att du är incheckad och sedan när, så att de kan bekräfta att du är på plats. Admin kan alltid granska och rätta en tid, och en avvikelse är aldrig ett automatiskt löneavdrag.</p>
          <Notice tone="info" className="mt-2">Frågor om hur dina uppgifter används? Kontakta admin.</Notice>
          <Link href="/bollplockare/notiser" className="text-brand-700 hover:underline">Mina notiser →</Link>
        </CardContent>
      </Card>
    </div>
  );
}
