#!/usr/bin/env bash
# Återställer en backup (från scripts/backup.sh): databasen och, om du anger den, filerna. Se docs/DRIFT.md avsnitt 7.
#
#   Torrkörning (ändrar INGET, kontrollerar bara att backupen är hel och läsbar):
#     scripts/restore.sh --dry-run golf-db-2026-11-26-0315.dump golf-files-2026-11-26-0315.tar.gz
#
#   Återställning utan Docker (till en TOM databas):
#     DATABASE_URL=postgresql://...  STORAGE_DIR=/data/storage  scripts/restore.sh golf-db-....dump golf-files-....tar.gz
#
#   Återställning med Docker Compose:
#     DOCKER_COMPOSE="docker compose --env-file .env.drift"  scripts/restore.sh golf-db-....dump golf-files-....tar.gz
#
# Prova alltid först mot en tillfällig testdatabas (se "Återställningsprov" i docs/DRIFT.md), inte mot driftdatabasen.
# För att kunna LÄSA bilderna efter återställningen måste appen ha samma APP_SECRET som när backupen togs (den ligger aldrig i backupen).
# OBS: skrivet men inte provkört mot en riktig pg_restore (den saknades i utvecklingsmiljön). Torrkörningen är provkörd med låtsasverktyg.
set -euo pipefail

dry=0
if [ "${1:-}" = "--dry-run" ]; then dry=1; shift; fi
dump="${1:?Ange dumpfilen (.dump). Använd --dry-run först för att bara kontrollera.}"
files="${2:-}"
DOCKER_COMPOSE="${DOCKER_COMPOSE:-}"

[ -f "$dump" ] || { echo "Hittar inte $dump" >&2; exit 1; }
[ -z "$files" ] || [ -f "$files" ] || { echo "Hittar inte $files" >&2; exit 1; }

# 1. Kontrollera att backupen är hel (samma kontroller som en riktig återställning skulle göra först).
dir="$(cd "$(dirname "$dump")" && pwd)"
sums="$(ls "$dir"/golf-*.sha256 2>/dev/null | grep -F "$(basename "$dump" | sed -E 's/^golf-db-//; s/\.dump$//')" || true)"
if [ -n "$sums" ]; then
  ( cd "$dir" && { sha256sum -c "$(basename "$sums")" 2>/dev/null || shasum -a 256 -c "$(basename "$sums")"; } ) || { echo "Kontrollsumman stämmer inte: backupen är skadad." >&2; exit 1; }
else
  echo "Obs: ingen .sha256-fil hittades bredvid dumpen, så skadade filer kan inte upptäckas."
fi
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "$dump" > /dev/null || { echo "Dumpen går inte att läsa." >&2; exit 1; }
  echo "Dumpen går att läsa."
else
  echo "Obs: pg_restore finns inte här, dumpens innehåll kunde inte listas."
fi
if [ -n "$files" ]; then
  tar -tzf "$files" > /dev/null || { echo "Filarkivet går inte att läsa." >&2; exit 1; }
  echo "Filarkivet går att läsa ($(tar -tzf "$files" | grep -vc '/$' || true) filer)."
fi

if [ "$dry" = 1 ]; then
  echo "Torrkörning klar. Inget har ändrats."
  exit 0
fi

# 2. Själva återställningen.
if [ -z "$DOCKER_COMPOSE" ]; then
  : "${DATABASE_URL:?Sätt DATABASE_URL (eller DOCKER_COMPOSE för Docker Compose)}"
  [ -z "$files" ] || : "${STORAGE_DIR:?Sätt STORAGE_DIR för att återställa filerna}"
fi
echo "Återställer $dump. Befintliga tabeller i målet ersätts."
read -r -p "Skriv JA för att fortsätta: " answer
[ "$answer" = "JA" ] || { echo "Avbröt."; exit 1; }

if [ -n "$DOCKER_COMPOSE" ]; then
  # shellcheck disable=SC2086
  $DOCKER_COMPOSE exec -T db pg_restore -U golf -d golf_admin --clean --if-exists --no-owner < "$dump"
else
  pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$dump"
fi
echo "Databasen återställd."

if [ -n "$files" ]; then
  if [ -n "$DOCKER_COMPOSE" ]; then
    # shellcheck disable=SC2086
    $DOCKER_COMPOSE exec -T app tar -xzf - -C /data/storage < "$files"
    echo "Filerna återställda i app-containern (/data/storage)."
  else
    mkdir -p "$STORAGE_DIR"
    tar -xzf "$files" -C "$STORAGE_DIR"
    echo "Filerna återställda till $STORAGE_DIR."
  fi
fi
echo "Klart. Kontrollera /api/health, logga in som administratör och öppna ett gammalt dagsavslut med bild (bevisar att APP_SECRET stämmer)."
