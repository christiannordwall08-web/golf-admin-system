#!/usr/bin/env bash
# Nattlig backup: databasen (pg_dump) och dagsavslutsbilderna (STORAGE_DIR). Se docs/DRIFT.md avsnitt 7.
#
#   DATABASE_URL=postgresql://... STORAGE_DIR=/data/storage BACKUP_DIR=/backup KEEP_DAYS=30 scripts/backup.sh
#
# Schemalägg med cron, till exempel kl 03.15:   15 3 * * *  /sökväg/scripts/backup.sh
# Kopiera sedan BACKUP_DIR till en ANNAN plats än servern (annan maskin eller molnlagring).
#
# OBS: skriptet är skrivet men inte provkört här (pg_dump saknades i utvecklingsmiljön). Prova det och en ÅTERSTÄLLNING
# (scripts/restore.sh) en gång innan du litar på det.
set -euo pipefail

: "${DATABASE_URL:?Sätt DATABASE_URL}"
BACKUP_DIR="${BACKUP_DIR:-./backup}"
KEEP_DAYS="${KEEP_DAYS:-30}"
STORAGE_DIR="${STORAGE_DIR:-}"
stamp="$(date +%F-%H%M)"

umask 077 # backuper innehåller personuppgifter: bara ägaren får läsa
mkdir -p "$BACKUP_DIR"

db_file="$BACKUP_DIR/golf-db-$stamp.dump"
pg_dump "$DATABASE_URL" --format=custom --no-owner --file="$db_file"
echo "Databas sparad: $db_file ($(du -h "$db_file" | cut -f1))"

if [ -n "$STORAGE_DIR" ] && [ -d "$STORAGE_DIR" ]; then
  files_file="$BACKUP_DIR/golf-files-$stamp.tar.gz"
  tar -czf "$files_file" -C "$STORAGE_DIR" .
  echo "Filer sparade: $files_file ($(du -h "$files_file" | cut -f1))"
fi

# Rensa backuper som är äldre än KEEP_DAYS dagar.
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'golf-db-*.dump' -o -name 'golf-files-*.tar.gz' \) -mtime "+$KEEP_DAYS" -print -delete

# Kontrollera att dumpen går att läsa (listar innehållet, ändrar ingenting).
pg_restore --list "$db_file" > /dev/null
echo "Dumpen kontrollerad."
