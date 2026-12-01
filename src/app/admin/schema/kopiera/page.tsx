import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { addDaysToDateString, stockholmDateOf } from "@/domain/time";
import { requireAdminArea } from "@/server/auth/current-user";
import { CopyForm } from "./_components/copy-form";

export const metadata: Metadata = { title: "Kopiera schema" };

/** Måndagen i veckan för ett datum. */
function mondayOf(date: string): string {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = söndag
  return addDaysToDateString(date, -((wd + 6) % 7));
}

export default async function Page() {
  await requireAdminArea();
  const monday = mondayOf(stockholmDateOf(new Date()));
  const defaults = { from: monday, to: addDaysToDateString(monday, 6), targetStart: addDaysToDateString(monday, 7) }; // denna vecka → nästa vecka
  return (
    <>
      <Link href="/admin/schema" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Schema</Link>
      <PageHeader title="Kopiera schema" description="Kopiera en vecka eller en månad framåt, så slipper du lägga in samma pass igen." />
      <Card>
        <CardHeader>
          <CardTitle>Vad ska kopieras?</CardTitle>
          <CardDescription>Förvalt är den här veckan till nästa vecka. För en månad: välj månadens första och sista dag och starta på första dagen i nästa månad (samma veckodag följs inte automatiskt, passen flyttas lika många dagar). Dubbelbokningar, stängda dagar och datum som redan varit hoppas över med en förklaring.</CardDescription>
        </CardHeader>
        <CardContent><CopyForm defaults={defaults} /></CardContent>
      </Card>
    </>
  );
}
