import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { WorkCategory } from "@/domain/roles";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { OVERTIME_STATUS_LABEL, listMyOvertime, listReportableShifts } from "@/server/services/overtime";
import { cancelOvertimeAction } from "./actions";
import { OvertimeForm } from "./overtime-form";

const TONE = { PENDING: "warning", APPROVED: "success", DENIED: "danger", CANCELLED: "neutral" } as const;

/** "Jobbade du längre?" Personen rapporterar extra tid på ett avslutat pass och ser svaret från admin. */
export async function OvertimeCard({ category }: { category: WorkCategory }) {
  const { session } = await requireEmployeeArea(category);
  const actor = toActor(session);
  const [shifts, mine] = await Promise.all([listReportableShifts(getDb(), actor, category), listMyOvertime(getDb(), actor, category)]);
  if (shifts.length === 0 && mine.length === 0) return null;
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Jobbade du längre än passet?</CardTitle>
        <CardDescription>Berätta hur många minuter extra du jobbade. Admin godkänner, och först då räknas tiden till din lön.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {shifts.length > 0 ? <OvertimeForm category={category} shifts={shifts} /> : <p className="text-sm text-ink-muted">Du har inga avslutade pass att rapportera extra tid för just nu.</p>}
        {mine.length > 0 ? (
          <ul className="divide-y divide-line rounded-lg border border-line text-sm">
            {mine.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <span className="font-medium first-letter:uppercase">{r.shiftLabel}</span>
                <span>{r.minutes} min</span>
                <Badge tone={TONE[r.status]}>{OVERTIME_STATUS_LABEL[r.status]}</Badge>
                {r.decisionComment ? <span className="text-xs text-ink-muted">Svar: {r.decisionComment}</span> : null}
                {r.status === "PENDING" ? (
                  <form action={cancelOvertimeAction} className="ml-auto">
                    <input type="hidden" name="id" value={r.id} />
                    <Button type="submit" variant="ghost" size="sm">Avbryt</Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}
