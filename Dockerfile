# Golf Admin System: produktionsbild. Byggs i tre steg: beroenden, bygge, körning (som icke-root).
# OBS: den här filen är skriven men inte provkörd i just den här miljön (Docker saknades). Följ docs/DRIFT.md och prova en gång.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
# postinstall genererar Prisma-klienten
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Bygget kräver inga hemligheter: miljövariabler läses först vid körning.
RUN npm run build

FROM node:22-bookworm-slim AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 STORAGE_DIR=/data/storage
RUN useradd --system --uid 10001 --create-home app && mkdir -p /data/storage && chown -R app /data
COPY --from=build --chown=app /app ./
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Tillämpar nya migrationer (säkert att köra varje gång, rör bara det som saknas) och startar sedan appen.
CMD ["sh", "-c", "npx prisma migrate deploy && npm start"]
