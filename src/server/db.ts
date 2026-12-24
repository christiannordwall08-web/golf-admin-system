import "server-only";
import { type PrismaClient, createPrismaClient } from "./db-client";
import { env } from "./env";

const globalForDb = globalThis as unknown as { __golfDb?: PrismaClient };

/** Delad databasklient (en per process, överlever hot reload i utveckling). */
export function getDb(): PrismaClient {
  if (!globalForDb.__golfDb) {
    // På Vercel+Neon finns även en direkt (opoolad) adress. Den används i första hand, eftersom appen skickar
    // TimeZone=UTC vid uppkoppling och poolern inte alltid tar emot det (se db-client.ts och docs/DRIFT.md).
    globalForDb.__golfDb = createPrismaClient(process.env.DATABASE_URL_UNPOOLED || env().DATABASE_URL);
  }
  return globalForDb.__golfDb;
}
