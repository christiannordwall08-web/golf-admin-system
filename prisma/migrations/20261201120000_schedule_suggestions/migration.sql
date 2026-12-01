-- Vilka som ingår i schemaförslag (golfshopens juniorer). Admin väljer. Additiv ändring: standardvärde false, inget befintligt ändras.
ALTER TABLE "Employee" ADD COLUMN "inScheduleSuggestions" BOOLEAN NOT NULL DEFAULT false;
