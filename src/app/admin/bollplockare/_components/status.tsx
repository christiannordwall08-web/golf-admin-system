import { Badge } from "@/components/ui/badge";
import { WORK_STATE_LABEL, type WorkState } from "@/modules/bollplockare/domain/worktime";

const STATE_TONE: Record<WorkState, "neutral" | "info" | "success" | "warning" | "danger" | "brand"> = {
  SCHEDULED: "neutral",
  AWAITING_CHECK_IN: "warning",
  ACTIVE: "success",
  PAUSED: "danger",
  COMPLETED: "info",
  NEEDS_REVIEW: "warning",
  APPROVED: "brand",
  CANCELLED: "neutral",
};

export function StateBadge({ state }: { state: WorkState }) {
  return <Badge tone={STATE_TONE[state]}>{WORK_STATE_LABEL[state]}</Badge>;
}
