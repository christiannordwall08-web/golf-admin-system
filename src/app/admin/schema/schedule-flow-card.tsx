import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { CATEGORY_LABEL } from "@/domain/roles";
import { SCHEDULE_FLOW_HELP, SCHEDULE_FLOW_LABEL, type ScheduleFlowStatus } from "@/domain/schedule-flow";
import { formatDateShort, formatMonthYear } from "@/domain/time";
import type { ScheduleFlow } from "@/server/services/schedule-flow";
import { finalizeScheduleAction, remindUnansweredAction } from "./actions";

const TONE: Record<ScheduleFlowStatus, "neutral" | "warning" | "info" | "danger" | "success" | "brand"> = {
  EMPTY: "neutral",
  DRAFT: "warning",
  SENT: "info",
  WAITING: "warning",
  CHANGE_REQUESTED: "danger",
  APPROVED: "success",
  FINAL: "brand",
};

const names = (list: { name: string; count: number }[]) => list.map((n) => `${n.name} (${n.count})`).join(", ");

/** Schemats läge för en grupp och månad: vad som hänt, vem som inte svarat och nästa steg för Admin. */
export function ScheduleFlowCard({ flow }: { flow: ScheduleFlow }) {
  const published = flow.counts.pending + flow.counts.approved + flow.counts.changeRequested;
  const hidden = (
    <>
      <input type="hidden" name="category" value={flow.category} />
      <input type="hidden" name="year" value={flow.year} />
      <input type="hidden" name="month" value={flow.month} />
    </>
  );
  const month = formatMonthYear(flow.year, flow.month);
  const canFinalize = flow.counts.draft === 0 && flow.counts.changeRequested === 0 && ["SENT", "WAITING", "APPROVED"].includes(flow.status);
  return (
    <Card className="mb-4">
      <CardContent className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold">{CATEGORY_LABEL[flow.category]} · {month}</h2>
          <Badge tone={TONE[flow.status]}>{SCHEDULE_FLOW_LABEL[flow.status]}</Badge>
          {published > 0 ? <span className="text-sm text-ink-muted">{flow.counts.approved} av {published} pass godkända</span> : null}
        </div>
        <p className="text-sm text-ink-muted">
          {flow.status === "FINAL" && flow.finalizedAt ? `Fastställt ${formatDateShort(flow.finalizedAt)}. Ändras något efter det blir schemat "Godkänt" igen.` : SCHEDULE_FLOW_HELP[flow.status]}
        </p>

        {flow.notAnswered.length > 0 ? (
          <p className="text-sm"><b>Har inte svarat:</b> {names(flow.notAnswered)}</p>
        ) : null}
        {flow.changeRequests.length > 0 ? (
          <p className="text-sm">
            <b>Vill ha ändring:</b> {names(flow.changeRequests)}{" "}
            <Link href="/admin/passbyten" className="inline-flex items-center gap-1 text-brand-700 hover:underline">Öppna passbyten <ArrowRight className="size-3.5" aria-hidden /></Link>
          </p>
        ) : null}

        {flow.notAnswered.length > 0 || canFinalize ? (
          <div className="flex flex-wrap gap-2">
            {flow.notAnswered.length > 0 ? (
              <form action={remindUnansweredAction}>
                {hidden}
                <ConfirmSubmitButton size="sm" variant="secondary" confirmText={`Skicka en påminnelse till ${flow.notAnswered.length} ${flow.notAnswered.length === 1 ? "person" : "personer"} som inte svarat?`} pendingText="Skickar…">
                  Påminn dem som inte svarat
                </ConfirmSubmitButton>
              </form>
            ) : null}
            {canFinalize ? (
              <form action={finalizeScheduleAction}>
                {hidden}
                {flow.counts.pending > 0 ? <input type="hidden" name="acceptUnanswered" value="on" /> : null}
                <ConfirmSubmitButton
                  size="sm"
                  confirmText={flow.counts.pending > 0 ? `${flow.counts.pending} pass är inte besvarade. Fastställa schemat för ${month} ändå? Alla får besked.` : `Fastställa schemat för ${month}? Alla får besked.`}
                  pendingText="Fastställer…"
                >
                  Fastställ schemat
                </ConfirmSubmitButton>
              </form>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
