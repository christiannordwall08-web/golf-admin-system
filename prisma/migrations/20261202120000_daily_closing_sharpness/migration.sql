-- Oskärpekontroll (mäts i webbläsaren, se src/domain/image-sharpness.ts). Null = ingen mätning (äldre avslut eller gammal webbläsare).
ALTER TABLE "DailyClosing" ADD COLUMN     "sharpnessScore" INTEGER;
ALTER TABLE "DailyClosing" ADD CONSTRAINT "DailyClosing_sharpnessScore_range" CHECK ("sharpnessScore" IS NULL OR ("sharpnessScore" >= 0 AND "sharpnessScore" <= 9999999));
