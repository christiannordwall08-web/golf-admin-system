#!/usr/bin/env bash
# Nattlig backup: databasen (pg_dump) OCH filerna (dagsavslutsbilder, bollplockarfoton, profilbilder i STORAGE_DIR). Se docs/DRIFT.md avsnitt 7.
#
# Två sätt att köra, beroende på hur systemet är installerat:
#
#  A) Med Docker Compose (docker-compose.yml i repot; databasen nås bara inifrån Docker, därför går dumpen via containern):
#       DOCKER_COMPOSE="docker compose --env-file .env.drift" BACKUP_DIR=/backup scripts/backup.sh
#     Databasen dumpas med `pg_dump` i db-containern och filerna tas ur app-containern (/data/storage).
#
#  B) Utan Docker (Postgres nås direkt, pg_dump finns på servern):
#       DATABASE_URL=postgresql://... STORAGE_DIR=/data/storage BACKUP_DIR=/backup KEEP_DAYS=30 scripts/backup.sh
#
# Schemalägg med cron, till exempel kl 03.15:   15 3 * * *  cd /sökväg/till/repot && /sökväg/scripts/backup.sh
# Kopiera sedan BACKUP_DIR till en ANNAN plats än servern (annan maskin eller molnlagring).
#
# VIKTIGT om APP_SECRET: filerna ligger krypterade i backupen (nyckeln härleds ur APP_SECRET). Förvara APP_SECRET SKILT från backupen
# (lösenordshanterare eller kassaskåp), men spara den säkert: utan den går bilderna inte att läsa efter en återställning.
# Skriptet läser, skriver och sparar aldrig APP_SECRET.
#
# OBS: skriptet är skrivet men inte provkört mot en riktig pg_dump (den saknades i utvecklingsmiljön). Logiken är torrkörd med en
# låtsas-pg_dump. Prova det och en ÅTERSTÄLLNING (scripts/restore.sh) en gång innan du litar på det.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backup}"
KEEP_DAYS="${KEEP_DAYS:-30}"
STORAGE_DIR="${STORAGE_DIR:-}"
DOCKER_COMPOSE="${DOCKER_COMPOSE:-}"
stamp="$(date +%F-%H%M)"

if [ -z "$DOCKER_COMPOSE" ]; then
  : "${DATABASE_URL:?Sätt DATABASE_URL (eller DOCKER_COMPOSE för Docker Compose)}"
  if [ -z "$STORAGE_DIR" ]; then
    echo "VARNING: STORAGE_DIR är inte satt, så bilder och foton tas INTE med i backupen. Sätt STORAGE_DIR (i Docker: se DOCKER_COMPOSE)." >&2
    [ "${ALLOW_NO_FILES:-}" = "1" ] || { echo "Avbryter. Sätt ALLOW_NO_FILES=1 om du medvetet bara vill ta databasen." >&2; exit 1; }
  elif [ ! -d "$STORAGE_DIR" ]; then
    echo "FEL: STORAGE_DIR ($STORAGE_DIR) finns inte. Backupen skulle sakna alla bilder." >&2
    exit 1
  fi
fi

umask 077 # backuper innehåller personuppgifter: bara ägaren får läsa
mkdir -p "$BACKUP_DIR"

db_file="$BACKUP_DIR/golf-db-$stamp.dump"
files_file="$BACKUP_DIR/golf-files-$stamp.tar.gz"
cleanup_partial() { rm -f "$db_file" "$files_file"; }

if [ -n "$DOCKER_COMPOSE" ]; then
  # shellcheck disable=SC2086
  $DOCKER_COMPOSE exec -T db pg_dump -U golf -d golf_admin --format=custom --no-owner > "$db_file" || { cleanup_partial; echo "pg_dump via Docker misslyckades." >&2; exit 1; }
else
  pg_dump "$DATABASE_URL" --format=custom --no-owner --file="$db_file" || { cleanup_partial; echo "pg_dump misslyckades." >&2; exit 1; }
fi
echo "Databas sparad: $db_file ($(du -h "$db_file" | cut -f1))"

if [ -n "$DOCKER_COMPOSE" ]; then
  # shellcheck disable=SC2086
  $DOCKER_COMPOSE exec -T app tar -czf - -C /data/storage . > "$files_file" || { cleanup_partial; echo "Kunde inte läsa filerna ur app-containern." >&2; exit 1; }
  echo "Filer sparade: $files_file ($(du -h "$files_file" | cut -f1))"
elif [ -n "$STORAGE_DIR" ]; then
  tar -czf "$files_file" -C "$STORAGE_DIR" .
  echo "Filer sparade: $files_file ($(du -h "$files_file" | cut -f1))"
fi

# Kontrollera att båda går att läsa (listar innehållet, ändrar ingenting) och skriv kontrollsummor så att en trasig kopia upptäcks senare.
pg_restore --list "$db_file" > /dev/null
echo "Dumpen kontrollerad."
if [ -f "$files_file" ]; then
  tar -tzf "$files_file" > /dev/null
  echo "Filarkivet kontrollerat ($(tar -tzf "$files_file" | grep -vc '/$' || true) filer)."
fi
sha() { sha256sum "$@" 2>/dev/null || shasum -a 256 "$@"; } # Linux eller macOS
sums="$BACKUP_DIR/golf-$stamp.sha256"
( cd "$BACKUP_DIR" && sha "$(basename "$db_file")" $([ -f "$files_file" ] && basename "$files_file") > "$(basename "$sums")" )
echo "Kontrollsummor: $sums"

# Rensa backuper som är äldre än KEEP_DAYS dagar (först efter att den nya lyckats).
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'golf-db-*.dump' -o -name 'golf-files-*.tar.gz' -o -name 'golf-*.sha256' \) -mtime "+$KEEP_DAYS" -print -delete
echo "Klart. Kopiera $BACKUP_DIR till en annan plats. Förvara APP_SECRET skilt från backupen men säkert."
