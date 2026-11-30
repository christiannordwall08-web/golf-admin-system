-- Ledighet och tillgänglighet (förfrågningar från personalen som admin beslutar om) samt datum på justeringar i låst månad.
-- Additiv ändring: inget befintligt ändras.

ALTER TYPE "NotificationType" ADD VALUE 'TIME_OFF_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE 'TIME_OFF_DECIDED';
ALTER TYPE "NotificationType" ADD VALUE 'TIME_OFF_CANCELLED';

CREATE TYPE "TimeOffKind" AS ENUM ('UNAVAILABLE', 'VACATION');
CREATE TYPE "TimeOffStatus" AS ENUM ('PENDING', 'APPROVED', 'DENIED', 'CANCELLED');

CREATE TABLE "TimeOffRequest" (
  "id"              TEXT NOT NULL,
  "employeeId"      TEXT NOT NULL,
  "kind"            "TimeOffKind" NOT NULL,
  "startDate"       DATE NOT NULL,
  "endDate"         DATE NOT NULL,
  "note"            TEXT,
  "status"          "TimeOffStatus" NOT NULL DEFAULT 'PENDING',
  "decidedById"     TEXT,
  "decidedAt"       TIMESTAMPTZ(3),
  "decisionComment" TEXT,
  "createdAt"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "TimeOffRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TimeOffRequest_dates_chk" CHECK ("endDate" >= "startDate" AND "endDate" - "startDate" <= 92),
  CONSTRAINT "TimeOffRequest_decision_chk" CHECK ("status" IN ('PENDING', 'CANCELLED') OR ("decidedById" IS NOT NULL AND "decidedAt" IS NOT NULL))
);
CREATE INDEX "TimeOffRequest_employeeId_startDate_idx" ON "TimeOffRequest"("employeeId", "startDate");
CREATE INDEX "TimeOffRequest_status_idx" ON "TimeOffRequest"("status");
ALTER TABLE "TimeOffRequest" ADD CONSTRAINT "TimeOffRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TimeOffRequest" ADD CONSTRAINT "TimeOffRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Datum som timlönen för justeringen värderades på (äldre rader saknar det).
ALTER TABLE "PayrollAdjustment" ADD COLUMN "effectiveDate" DATE;
