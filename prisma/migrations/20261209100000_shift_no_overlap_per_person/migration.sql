-- Ingen dubbelbokning av samma PERSON över hens anställningar (golfshop och bollplockare). Handskriven migration.
-- En person med två jobb har två Employee-rader med samma "userId". "Shift_no_overlap_per_employee" skyddar bara varje
-- anställning för sig, så samma människa kunde stå i butiken 11–15 och samtidigt vara schemalagd som bollplockare.
-- En exclusion constraint kan inte se "userId" (den ligger i en annan tabell), därför en constraint trigger.
-- Testas i tests/db/person-overlap.test.ts. Ändra INTE denna fil i efterhand – skapa en ny migration.
--
--  - Inställda pass räknas inte (samma som exclusion constraint). Anställningar utan konto ("userId" IS NULL) är bara sig själva.
--  - Överlapp inom samma anställning lämnas åt "Shift_no_overlap_per_employee" (som kan skjutas upp vid passbyten).
--  - Ett transaktionslås per person (pg_advisory_xact_lock) gör att två samtidiga transaktioner inte båda kan lägga in
--    ett krockande pass för samma person i var sin anställning.
--  - DEFERRABLE INITIALLY IMMEDIATE: kontrollen sker direkt, men kan skjutas upp som exclusion constraint om det behövs.

CREATE FUNCTION "shift_no_overlap_per_person"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  person TEXT;
BEGIN
  IF NEW."workStatus" = 'CANCELLED' THEN
    RETURN NULL;
  END IF;
  SELECT "userId" INTO person FROM "Employee" WHERE "id" = NEW."assignedEmployeeId";
  IF person IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('Shift_no_overlap_per_person:' || person));
  IF EXISTS (
    SELECT 1
      FROM "Shift" s
      JOIN "Employee" e ON e."id" = s."assignedEmployeeId"
     WHERE e."userId" = person
       AND s."assignedEmployeeId" <> NEW."assignedEmployeeId"
       AND s."id" <> NEW."id"
       AND s."workStatus" <> 'CANCELLED'
       AND tstzrange(s."startsAt", s."endsAt", '[)') && tstzrange(NEW."startsAt", NEW."endsAt", '[)')
  ) THEN
    RAISE EXCEPTION 'Shift_no_overlap_per_person: personen har redan ett överlappande pass i en annan anställning'
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "Shift_no_overlap_per_person"
  AFTER INSERT OR UPDATE OF "assignedEmployeeId", "startsAt", "endsAt", "workStatus" ON "Shift"
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW EXECUTE FUNCTION "shift_no_overlap_per_person"();

-- Kopplas en anställning till ett konto som redan har en annan anställning ("Lägg till arbetsplats", import) får det
-- inte uppstå en krock i efterhand.
CREATE FUNCTION "employee_no_overlap_per_person"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."userId" IS NULL OR NEW."userId" IS NOT DISTINCT FROM OLD."userId" THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('Shift_no_overlap_per_person:' || NEW."userId"));
  IF EXISTS (
    SELECT 1
      FROM "Shift" a
      JOIN "Shift" b ON tstzrange(a."startsAt", a."endsAt", '[)') && tstzrange(b."startsAt", b."endsAt", '[)')
      JOIN "Employee" eb ON eb."id" = b."assignedEmployeeId"
     WHERE a."assignedEmployeeId" = NEW."id"
       AND a."workStatus" <> 'CANCELLED'
       AND b."workStatus" <> 'CANCELLED'
       AND eb."userId" = NEW."userId"
       AND eb."id" <> NEW."id"
  ) THEN
    RAISE EXCEPTION 'Shift_no_overlap_per_person: anställningen har pass som krockar med personens andra anställning'
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "Employee_no_overlap_per_person"
  AFTER UPDATE OF "userId" ON "Employee"
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW EXECUTE FUNCTION "employee_no_overlap_per_person"();
