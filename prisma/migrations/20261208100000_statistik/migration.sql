-- Statistik: uppdelning av dagsavslutets summa (golfshop/range/moms, valfria) samt kostnader och säsongsdatum. Bara nytt, inget raderas.
-- CreateEnum
CREATE TYPE "OperatingCostKind" AS ENUM ('PURCHASES', 'OTHER');

-- AlterTable
ALTER TABLE "DailyClosing" ADD COLUMN     "rangeSalesOre" INTEGER,
ADD COLUMN     "shopSalesOre" INTEGER,
ADD COLUMN     "vatOre" INTEGER;

-- CreateTable
CREATE TABLE "OperatingCost" (
    "id" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "category" "WorkCategory" NOT NULL,
    "kind" "OperatingCostKind" NOT NULL,
    "amountOre" INTEGER NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMPTZ(3),
    "voidedById" TEXT,

    CONSTRAINT "OperatingCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatisticsSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "seasonStartMonth" INTEGER NOT NULL,
    "seasonStartDay" INTEGER NOT NULL,
    "seasonEndMonth" INTEGER NOT NULL,
    "seasonEndDay" INTEGER NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "StatisticsSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OperatingCost_month_category_idx" ON "OperatingCost"("month", "category");

-- AddForeignKey
ALTER TABLE "OperatingCost" ADD CONSTRAINT "OperatingCost_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperatingCost" ADD CONSTRAINT "OperatingCost_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatisticsSetting" ADD CONSTRAINT "StatisticsSetting_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Spärrar som Prisma inte kan uttrycka
ALTER TABLE "DailyClosing" ADD CONSTRAINT "DailyClosing_split_nonneg" CHECK (
  ("shopSalesOre" IS NULL OR "shopSalesOre" >= 0) AND ("rangeSalesOre" IS NULL OR "rangeSalesOre" >= 0) AND ("vatOre" IS NULL OR ("vatOre" >= 0 AND "vatOre" <= "dayTotalOre"))
);
-- Om uppdelningen anges ska den vara komplett och summera till dagens summa.
ALTER TABLE "DailyClosing" ADD CONSTRAINT "DailyClosing_split_sums" CHECK (
  ("shopSalesOre" IS NULL AND "rangeSalesOre" IS NULL) OR ("shopSalesOre" IS NOT NULL AND "rangeSalesOre" IS NOT NULL AND "shopSalesOre" + "rangeSalesOre" = "dayTotalOre")
);
ALTER TABLE "OperatingCost" ADD CONSTRAINT "OperatingCost_amount_nonneg" CHECK ("amountOre" >= 0);
ALTER TABLE "OperatingCost" ADD CONSTRAINT "OperatingCost_month_first_day" CHECK (EXTRACT(DAY FROM "month") = 1);
ALTER TABLE "StatisticsSetting" ADD CONSTRAINT "StatisticsSetting_valid" CHECK (
  "seasonStartMonth" BETWEEN 1 AND 12 AND "seasonEndMonth" BETWEEN 1 AND 12 AND "seasonStartDay" BETWEEN 1 AND 31 AND "seasonEndDay" BETWEEN 1 AND 31
);
