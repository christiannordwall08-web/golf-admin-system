import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const mocks = vi.hoisted(() => ({
  bollplockare: vi.fn(),
  schedTime: vi.fn(),
  ends: vi.fn(),
  flow: vi.fn(),
  monthEnd: vi.fn(),
}));

vi.mock("@/modules/bollplockare/server/sweeps", () => ({ runBollplockareSweeps: mocks.bollplockare }));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("@/server/storage/file-storage", () => ({ getStorage: () => ({}) }));
vi.mock("@/server/services/payroll", () => ({ registerScheduledTime: mocks.schedTime }));
vi.mock("@/server/services/employee-admin", () => ({ applyDueEmploymentEnds: mocks.ends }));
vi.mock("@/server/services/schedule-flow", () => ({ runScheduleSweeps: mocks.flow }));
vi.mock("@/server/services/monthly-report", () => ({ runMonthEndSweeps: mocks.monthEnd }));
vi.mock("@/server/services/email", () => ({ deliverPendingEmails: vi.fn(), emailConfig: () => null, smtpSender: vi.fn() }));
vi.mock("@/server/services/push", () => ({ deliverPendingPush: vi.fn(), pushConfig: () => null, webPushSender: vi.fn() }));

const SECRET = "x".repeat(32);
const req = () => new Request("http://localhost/api/internal/sweeps", { method: "POST", headers: { authorization: `Bearer ${SECRET}` } });

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("SWEEP_SECRET", SECRET);
  mocks.bollplockare.mockReset().mockResolvedValue({ ok: true });
  mocks.schedTime.mockReset().mockResolvedValue({ created: 0 });
  mocks.ends.mockReset().mockResolvedValue(2);
  mocks.flow.mockReset().mockResolvedValue({ flow: true });
  mocks.monthEnd.mockReset().mockResolvedValue({ month: true });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("schemalagda kontroller (sweeps)", () => {
  it("avslutar anställningar vars slutdatum passerat", async () => {
    const { POST } = await import("@/app/api/internal/sweeps/route");
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(mocks.ends).toHaveBeenCalledTimes(1);
    const body = await res.json();
    expect(body.employmentEnds).toBe(2);
    expect(body.failed).toEqual([]);
  });

  it("ett steg som kastar stoppar inte övriga och loggas utan personuppgifter", async () => {
    mocks.ends.mockRejectedValue(new Error("Anna Andersson 19900101-1234"));
    mocks.schedTime.mockRejectedValue(new Error("fel"));
    const { POST } = await import("@/app/api/internal/sweeps/route");
    const res = await POST(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.failed).toEqual(["schemalagd tid", "slutdatum för anställning"]);
    expect(body.employmentEnds).toBeNull();
    expect(mocks.flow).toHaveBeenCalled();
    expect(mocks.monthEnd).toHaveBeenCalled();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain("Anna");
    expect(logged).not.toContain("1234");
  });
});
