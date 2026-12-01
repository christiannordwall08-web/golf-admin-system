import type { Metadata } from "next";
import { ChangePasswordForm } from "@/components/account/change-password-form";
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
    </>
  );
}
