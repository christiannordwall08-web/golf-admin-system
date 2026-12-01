#!/usr/bin/env bash
# Återställer en backup (från scripts/backup.sh) till en TOM databas. Rör aldrig en databas med data utan att du bekräftar.
#
#   DATABASE_URL=postgresql://...  scripts/restore.sh golf-db-2026-11-26-0315.dump [golf-files-2026-11-26-0315.tar.gz]
#
# Prova alltid först mot en tillfällig testdatabas, inte mot driftdatabasen.
# OBS: skrivet men inte provkört här (pg_restore saknades i utvecklingsmiljön).
set -euo pipefail

: "${DATABASE_URL:?Sätt DATABASE_URL}"
dump="${1:?Ange dumpfilen (.dump)}"
files="${2:-}"

echo "Återställer $dump till databasen i DATABASE_URL."
read -r -p "Skriv JA för att fortsätta (befintliga tabeller ersätts): " answer
[ "$answer" = "JA" ] || { echo "Avbröt."; exit 1; }

pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$dump"
echo "Databasen återställd."

if [ -n "$files" ]; then
  : "${STORAGE_DIR:?Sätt STORAGE_DIR för att återställa filerna}"
  mkdir -p "$STORAGE_DIR"
  tar -xzf "$files" -C "$STORAGE_DIR"
  echo "Filerna återställda till $STORAGE_DIR."
fi
echo "Klart. Kontrollera /api/health och logga in som administratör."
