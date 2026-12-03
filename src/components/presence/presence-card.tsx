import { Card, CardContent } from "@/components/ui/card";
import { formatTime } from "@/domain/time";
import { listPresenceToCheck } from "@/modules/bollplockare/server/witness";
import type { Actor } from "@/server/services/pay-rates";
import { getDb } from "@/server/db";
import { PresenceRow } from "./presence-row";

/**
 * "Bollplockare på rangen": golfshopsanställd som jobbar idag, och Admin, bekräftar att de incheckade verkligen är där. Visas inte alls för
 * den som inte får kontrollera idag, eller när ingen är incheckad.
 */
export async function PresenceCard({ actor, now = new Date() }: { actor: Actor; now?: Date }) {
  const rows = await listPresenceToCheck(getDb(), actor, now);
  if (!rows || rows.length === 0) return null;
  const pending = rows.filter((r) => r.active && r.witnessStatus === null).length;
  return (
    <Card className="mb-6 border-2 border-brand-200">
      <CardContent className="p-0">
        <div className="border-b border-line px-4 py-3">
          <h2 className="text-base font-semibold">Bollplockare på rangen</h2>
          <p className="text-sm text-ink-muted">Titta ut på rangen: är de som checkat in verkligen där? {pending > 0 ? `${pending} har inte kontrollerats.` : "Alla incheckade är kontrollerade."}</p>
        </div>
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <PresenceRow key={r.entryId} entryId={r.entryId} name={r.name} since={formatTime(r.startedAt)} active={r.active} status={r.witnessStatus} byName={r.witnessByName} note={r.witnessNote} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
