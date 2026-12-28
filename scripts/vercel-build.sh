#!/usr/bin/env bash
# Bygget på Vercel (anropas från vercel.json).
# Migrationer körs bara mot produktionsdatabasen, eller mot en förhandsvisning som har en egen databas
# (sätt PREVIEW_DB_ISOLATED=true för Preview när Neons databasgrenar per förhandsvisning är påslagna).
# Annars skulle varje PR-förhandsvisning köra sina migrationer mot den riktiga databasen.
set -euo pipefail
if [ "${VERCEL_ENV:-}" = "production" ] || [ "${PREVIEW_DB_ISOLATED:-}" = "true" ]; then
  DATABASE_URL="${DATABASE_URL_UNPOOLED:-$DATABASE_URL}" npx prisma migrate deploy
else
  echo "Hoppar över migrationer (VERCEL_ENV=${VERCEL_ENV:-okänd}, ingen egen databas för förhandsvisningen)."
fi
npm run build
