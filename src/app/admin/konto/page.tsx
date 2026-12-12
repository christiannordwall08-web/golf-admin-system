import type { Metadata } from "next";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { PushSettings } from "@/components/account/push-settings";
import { pushConfig } from "@/server/services/push";
import { ProfileCard } from "@/components/account/profile-card";
import { getMyProfile } from "@/server/services/profile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/notice";
import { mustSetUpTwoFactor, requireAdminArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { formatDateShort } from "@/domain/time";
import { getPendingSetup, getTwoFactorStatus } from "@/server/services/two-factor";
import { TwoFactorPanel } from "./two-factor-panel";

export const metadata: Metadata = { title: "Mitt konto" };

export default async function Page() {
  const session = await requireAdminArea({ allowWithoutTwoFactor: true }); // får inte kräva tvåfaktor: här slås den på
  const profile = await getMyProfile(getDb(), session.user.id);
  const status = await getTwoFactorStatus(getDb(), session.user.id);
  // Pågående uppsättning kan bara visas om servern har sin hemliga nyckel; annars visas bara knappen (och ett begripligt fel vid klick).
  const pending = await getPendingSetup(getDb(), session.user.id).catch(() => null);
  return (
    <>
      <PageHeader title="Mitt konto" description={`Inloggad som ${session.user.displayName} (${session.user.email}).`} />
      {mustSetUpTwoFactor(session) ? (
        <Notice tone="warning" title="Slå på tvåfaktor först" className="mb-6">
          Av säkerhetsskäl måste alla administratörer ha tvåfaktor. Slå på den längre ner på sidan, så kan du fortsätta.
        </Notice>
      ) : null}
      <Card className="mb-6">
        <CardHeader><CardTitle>Profil</CardTitle><CardDescription>Bild och kontaktuppgifter. Namn och e-post för inloggning ändras av Admin.</CardDescription></CardHeader>
        <CardContent><ProfileCard name={session.user.displayName} avatarUrl={profile.avatarUrl} contact={profile.hasEmployee ? profile : null} /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Byt lösenord</CardTitle><CardDescription>Du loggas inte ut här, men alla dina andra inloggningar avslutas.</CardDescription></CardHeader>
        <CardContent><ChangePasswordForm /></CardContent>
      </Card>
      <Card className="mt-6">
        <CardHeader><CardTitle>Notiser i telefonen</CardTitle><CardDescription>Få en pushnotis när något händer som rör dig. Slås på per enhet.</CardDescription></CardHeader>
        <CardContent><PushSettings publicKey={pushConfig()?.publicKey ?? null} /></CardContent>
      </Card>
      <Card className="mt-6">
        <CardHeader><CardTitle>Tvåfaktorsinloggning</CardTitle><CardDescription>Extra skydd för administratörer: en kod från telefonen utöver lösenordet.</CardDescription></CardHeader>
        <CardContent>
          <TwoFactorPanel
            enabled={status.enabled}
            enabledAt={status.enabledAt ? formatDateShort(status.enabledAt) : null}
            recoveryCodesLeft={status.recoveryCodesLeft}
            pending={pending ? { secretGrouped: pending.secretGrouped, uri: pending.uri } : null}
            accountEmail={session.user.email}
          />
        </CardContent>
      </Card>
    </>
  );
}
