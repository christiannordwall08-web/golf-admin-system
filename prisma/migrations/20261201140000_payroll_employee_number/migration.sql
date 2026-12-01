-- Anställningsnummer i lönesystemet (för PAXml-exporten). Additiv, frivillig kolumn.

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "payrollEmployeeNumber" TEXT;

-- Handskriven regel: bara siffror, bokstäver och bindestreck, 1–20 tecken (samma som valideringen i employee-admin.ts).
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_payrollEmployeeNumber_format" CHECK ("payrollEmployeeNumber" IS NULL OR "payrollEmployeeNumber" ~ '^[A-Za-z0-9-]{1,20}$');
