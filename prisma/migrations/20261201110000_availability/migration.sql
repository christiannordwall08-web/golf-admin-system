-- Önskemål och tillgänglighet inför en månad (dagar man inte kan, dagar man gärna jobbar, önskat antal pass). Additiv ändring.

ALTER TYPE "NotificationType" ADD VALUE 'AVAILABILITY_REQUESTED';

CREATE TABLE "AvailabilitySubmission" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "cannotDates" DATE[],
    "preferDates" DATE[],
    "wantedShifts" INTEGER,
    "note" TEXT,
    "submittedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AvailabilitySubmission_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AvailabilitySubmission_month_check" CHECK ("month" BETWEEN 1 AND 12),
    CONSTRAINT "AvailabilitySubmission_wanted_check" CHECK ("wantedShifts" IS NULL OR "wantedShifts" BETWEEN 0 AND 31)
);

CREATE UNIQUE INDEX "AvailabilitySubmission_employeeId_year_month_key" ON "AvailabilitySubmission"("employeeId", "year", "month");

ALTER TABLE "AvailabilitySubmission" ADD CONSTRAINT "AvailabilitySubmission_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
