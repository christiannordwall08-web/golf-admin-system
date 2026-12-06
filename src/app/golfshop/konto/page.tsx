import type { Metadata } from "next";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { PushSettings } from "@/components/account/push-settings";
import { pushConfig } from "@/server/services/push";
import { ProfileCard } from "@/components/account/profile-card";
import { getDb } from "@/server/db";
import { getMyProfile } from "@/server/services/profile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireEmployeeArea } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Mitt konto" };

export default async function Page() {
  const { session } = await requireEmployeeArea("GOLFSHOP");
  const profile = await getMyProfile(getDb(), session.user.id);
  return (
    <>
      <PageHeader title="Mitt konto" description={`Inloggad som ${session.user.displayName} (${session.user.email}).`} />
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
    </>
  );
}
