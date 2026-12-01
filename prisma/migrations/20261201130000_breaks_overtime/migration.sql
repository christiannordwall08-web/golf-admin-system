-- Obetald rast och extra tid (övertid) i tidsregistreringen. Additiv ändring: nya kolumner har standardvärde 0, inget befintligt ändras.

ALTER TYPE "NotificationType" ADD VALUE 'OVERTIME_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE 'OVERTIME_DECIDED';

CREATE TYPE "OvertimeStatus" AS ENUM ('PENDING', 'APPROVED', 'DENIED', 'CANCELLED');

ALTER TABLE "WorkTimeEntry" ADD COLUMN "unpaidBreakMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WorkTimeEntry" ADD COLUMN "overtimeMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WorkTimeEntry" ADD CONSTRAINT "WorkTimeEntry_break_overtime_check" CHECK ("unpaidBreakMinutes" >= 0 AND "overtimeMinutes" >= 0);

CREATE TABLE "TimeRules" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "breakAfterMinutes" INTEGER NOT NULL DEFAULT 0,
    "breakMinutes" INTEGER NOT NULL DEFAULT 0,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TimeRules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TimeRules_range_check" CHECK ("breakAfterMinutes" BETWEEN 0 AND 1440 AND "breakMinutes" BETWEEN 0 AND 240)
);

CREATE TABLE "OvertimeRequest" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "workDate" DATE NOT NULL,
    "minutes" INTEGER NOT NULL,
    "note" TEXT,
    "status" "OvertimeStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMPTZ(3),
    "decisionComment" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OvertimeRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OvertimeRequest_minutes_check" CHECK ("minutes" BETWEEN 1 AND 600)
);

CREATE INDEX "OvertimeRequest_employeeId_workDate_idx" ON "OvertimeRequest"("employeeId", "workDate");
CREATE INDEX "OvertimeRequest_status_idx" ON "OvertimeRequest"("status");
-- högst en väntande begäran per pass
CREATE UNIQUE INDEX "OvertimeRequest_one_pending_per_shift" ON "OvertimeRequest"("shiftId") WHERE "status" = 'PENDING';

ALTER TABLE "TimeRules" ADD CONSTRAINT "TimeRules_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OvertimeRequest" ADD CONSTRAINT "OvertimeRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OvertimeRequest" ADD CONSTRAINT "OvertimeRequest_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OvertimeRequest" ADD CONSTRAINT "OvertimeRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
