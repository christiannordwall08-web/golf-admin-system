import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminArea } from "@/server/auth/current-user";
import { NewPersonForm } from "../_components/new-person-form";

export const metadata: Metadata = { title: "Ny anställd" };

export default async function NewPersonPage() {
  await requireAdminArea();
  return (
    <>
      <Link href="/admin/personal" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> Personal
      </Link>
      <PageHeader title="Ny anställd" description="Skapa en person med inloggning. Alla administratörer kan göra det." />
      <Card>
        <CardHeader>
          <CardTitle>Uppgifter</CardTitle>
          <CardDescription>
            Personen får en slumpad personlig kod som visas en enda gång. Den används som lösenord på inloggningssidan (Anställd eller Admin), tillsammans med e-postadressen.
          </CardDescription>
        </CardHeader>
        <CardContent><NewPersonForm /></CardContent>
      </Card>
    </>
  );
}
