import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE_NAME } from "@/server/auth/constants";
import { createSession, hashToken } from "@/server/auth/session-store";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

vi.mock("@/server/db", () => ({ getDb: () => testDb() }));
const { GET } = await import("@/app/login/skanna/route");

const db = testDb();
const SCAN = "/bollplockare/checka/abc123";
const HOUR = 3_600_000;

beforeEach(async () => {
  await resetDb(db);
});

function open(token?: string) {
  const url = `http://localhost:3002/login/skanna?next=${encodeURIComponent(SCAN)}`;
  return GET(new NextRequest(url, { headers: token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {} }));
}

describe("scanning av skylten loggar ut på servern (/login/skanna)", () => {
  it("en äldre anställdsession återkallas i databasen och kakan tas bort", async () => {
    const boll = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
    const { token } = await createSession(db, boll.user!.id, "EMPLOYEE", {}, new Date(Date.now() - 2 * HOUR));
    const res = await open(token);
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login/anstalld/bollplockare");
    expect(to.searchParams.get("next")).toBe(SCAN);
    expect(await db.session.findUnique({ where: { id: hashToken(token) } })).toBeNull();
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=;`);
  });

  it("nyss inloggad (till exempel med inloggningslapp) släpps igenom utan ny inloggning", async () => {
    const boll = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
    const { token } = await createSession(db, boll.user!.id, "EMPLOYEE");
    const res = await open(token);
    expect(res.headers.get("location")).toBe(`http://localhost:3002${SCAN}?inloggad=1`);
    expect(await db.session.findUnique({ where: { id: hashToken(token) } })).not.toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("Admin loggas inte ut av att öppna skyltens adress", async () => {
    const admin = await makeAdmin(db);
    const { token } = await createSession(db, admin.id, "ADMIN", {}, new Date(Date.now() - 2 * HOUR));
    const res = await open(token);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/admin");
    expect(await db.session.findUnique({ where: { id: hashToken(token) } })).not.toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("utan kaka eller med okänd kaka: till inloggningen", async () => {
    expect(new URL((await open()).headers.get("location")!).pathname).toBe("/login/anstalld/bollplockare");
    const res = await open("okand-token");
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login/anstalld/bollplockare");
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=;`);
  });

  it("bara skyltens sökväg godtas som mål", async () => {
    const res = await GET(new NextRequest(`http://localhost:3002/login/skanna?next=${encodeURIComponent("https://evil.example/")}`));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });
});
