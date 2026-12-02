import type { Metadata } from "next";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { PushSettings } from "@/components/account/push-settings";
import { pushConfig } from "@/server/services/push";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireEmployeeArea } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Mitt konto" };

export default async function Page() {
  const { session } = await requireEmployeeArea("GOLFSHOP");
  return (
    <>
      <PageHeader title="Mitt konto" description={`Inloggad som ${session.user.displayName} (${session.user.email}). Namn och e-post ändras av admin.`} />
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
