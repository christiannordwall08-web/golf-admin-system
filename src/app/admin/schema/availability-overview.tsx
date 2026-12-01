import { CATEGORY_LABEL, type WorkCategory } from "@/domain/roles";
import { formatMonthYear } from "@/domain/time";
import type { AvailabilityRow } from "@/server/services/availability";

/** Dagnumren i en lista ("3, 4, 10"), utan månad: listan hör ju till månaden som visas. */
const days = (dates: string[]) => dates.map((d) => Number(d.slice(8))).join(", ");

/** Admin ser vem som lämnat önskemål för månaden, med vilka dagar och hur många pass personen vill ha. */
export function AvailabilityOverview({ category, year, month, rows }: { category: WorkCategory; year: number; month: number; rows: AvailabilityRow[] }) {
  if (rows.length === 0) return null;
  const done = rows.filter((r) => r.submitted).length;
  return (
    <details className="mb-4 rounded-card border border-line bg-white shadow-card">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
        Önskemål · {CATEGORY_LABEL[category]} · {formatMonthYear(year, month)} <span className="font-normal text-ink-muted">({done} av {rows.length} har lämnat)</span>
      </summary>
      <ul className="divide-y divide-line border-t border-line text-sm">
        {rows.map((r) => (
          <li key={r.employeeId} className="flex flex-col gap-0.5 px-4 py-2.5">
            <span className="font-medium">{r.name}</span>
            {r.submitted ? (
              <span className="text-ink-muted">
                {r.cannot.length > 0 ? <>Kan inte: <b className="text-danger-700">{days(r.cannot)}</b>. </> : "Inga dagar som inte går. "}
                {r.prefer.length > 0 ? <>Gärna: <b className="text-emerald-800">{days(r.prefer)}</b>. </> : null}
                {r.wantedShifts !== null ? <>Vill ha {r.wantedShifts} pass. </> : null}
                {r.note ? <i>{r.note}</i> : null}
              </span>
            ) : (
              <span className="text-ink-muted">Har inte lämnat något än.</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
