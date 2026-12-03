import { Flag, Palette, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Brand } from "@/components/layout/brand";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { getDb } from "@/server/db";
import { PREVIEW_COOKIE, findPreviewProfile } from "@/server/dev-preview";
import { Button } from "@/components/ui/button";
import { createTestShiftAction } from "./actions";
import { CreateProfileForm } from "./create-profile-form";

export const metadata: Metadata = { title: "Förhandsvisning" };

const linkBtn = "inline-flex h-10 w-full items-center justify-center rounded-lg bg-brand-700 px-4 text-sm font-medium text-white shadow-card hover:bg-brand-800";

export default async function DevHome({ searchParams }: { searchParams: Promise<{ saknas?: string; ny?: string; klart?: string }> }) {
  const sp = await searchParams;
  const profile = await findPreviewProfile(getDb(), (await cookies()).get(PREVIEW_COOKIE)?.value);
  const creating = !profile || sp.ny === "1";

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6">
      <Brand className="mb-8" />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Förhandsvisning</h1>
        <Badge tone="warning">Endast lokalt · testdata</Badge>
      </div>

      <Notice tone="info" className="mb-6">
        Lokalt förhandsvisningsläge: du kommer in utan lösenord för att se hur allt ser ut. Det finns två separata inloggningar, Admin och
        Anställd, och här kan samma person prova båda. Läget finns inte i drift och alla behörighetskontroller gäller som vanligt.
      </Notice>
      {sp.saknas ? <Notice tone="warning" title="Anställningen saknas" className="mb-6">Testprofilen saknar anställning där. Skapa ett nytt konto.</Notice> : null}

      {creating ? (
        <Card>
          <CardHeader>
            <CardTitle>Skapa ditt konto</CardTitle>
            <CardDescription>
              Bara förnamn och efternamn. Kontot blir administratör och anställd i både Golfshop och Bollplockare, med timlön och ett testschema, så att du kan se alla vyer.
            </CardDescription>
          </CardHeader>
          <CardContent><CreateProfileForm /></CardContent>
        </Card>
      ) : null}

      {profile ? (
        <>
          <p className="mb-3 mt-2 text-sm text-ink-muted">Testprofil: <span className="font-medium text-ink">{profile.name}</span> · <a href="/dev?ny=1" className="text-brand-700 underline">skapa ett annat konto</a></p>
          <div className="grid gap-4 sm:grid-cols-2">
            {[
              { href: "/dev/as/admin", icon: ShieldCheck, title: "Admin-inloggning", text: "Alla anställda, löner, arbetade och kommande timmar samt hela scheman för både Golfshop och Bollplockare.", label: "Logga in som Admin" },
              { href: "/login/anstalld", icon: Flag, title: "Anställd-inloggning", text: "Du väljer först om du jobbar i golfshopen, som bollplockare eller båda. Sedan ser du bara dina egna uppgifter.", label: "Logga in som anställd" },
            ].map((v) => (
              <Card key={v.href} className="flex flex-col">
                <CardHeader>
                  <span className="mb-2 flex size-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><v.icon className="size-5" aria-hidden /></span>
                  <CardTitle>{v.title}</CardTitle>
                  <CardDescription>{v.text}</CardDescription>
                </CardHeader>
                <CardContent className="mt-auto">
                  {/* Vanlig länk (inte next/link): GET skapar en session och ska aldrig förhämtas. */}
                  <a href={v.href} className={linkBtn}>{v.label}</a>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      ) : null}

      {profile ? (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle>Testpass som kan checkas in nu</CardTitle>
            <CardDescription>Lägger in ett publicerat bollplockarpass åt testkontot idag och låter rangen stänga om 15 minuter, så att incheckning med QR-koden är öppen. Koden hittar du som Admin under Bollplockare → Rangens inställningar → Skylt med QR-kod.</CardDescription>
          </CardHeader>
          <CardContent>
            {sp.klart ? <Notice tone="success" className="mb-3">Testpasset är inlagt. Logga in som anställd (bollplockare) och öppna länken från skylten.</Notice> : null}
            <form action={createTestShiftAction}><Button type="submit">Skapa testpass idag</Button></form>
          </CardContent>
        </Card>
      ) : null}

      <Card className="mt-4">
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Palette className="size-5" aria-hidden /></span>
            <div>
              <p className="font-medium">Komponentgalleri och riktiga inloggningssidor</p>
              <p className="text-sm text-ink-muted">Färger, knappar, statusmarkeringar och hur inloggningsvalet ser ut.</p>
            </div>
          </div>
          <div className="flex gap-2">
            <a href="/dev/design" className="inline-flex h-10 items-center rounded-lg border border-line bg-white px-4 text-sm font-medium shadow-card hover:bg-brand-50">Galleri</a>
            <a href="/login" className="inline-flex h-10 items-center rounded-lg border border-line bg-white px-4 text-sm font-medium shadow-card hover:bg-brand-50">Inloggningsval</a>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
