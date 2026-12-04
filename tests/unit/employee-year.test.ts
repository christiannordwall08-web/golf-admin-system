import { describe, expect, it } from "vitest";
import { summarizeEmployeeYear } from "@/domain/employee-year";
import { localToInstant } from "@/domain/time";

const NOW = localToInstant("2026-06-15", "12:00");
const shift = (date: string, workStatus: "SCHEDULED" | "COMPLETED" | "CANCELLED" | "ABSENT" = "SCHEDULED") => ({ localDate: date, startsAt: localToInstant(date, "11:00"), workStatus });
const rates = [
  { id: "a", validFrom: "2026-01-01", validTo: "2026-05-01", hourlyRateOre: 12000 },
  { id: "b", validFrom: "2026-05-01", validTo: null, hourlyRateOre: 15000 },
];

describe("summarizeEmployeeYear", () => {
  it("räknar pass per typ och bara årets pass", () => {
    const s = summarizeEmployeeYear({
      year: 2026,
      shifts: [shift("2026-03-02"), shift("2026-06-10", "COMPLETED"), shift("2026-06-20"), shift("2026-04-01", "CANCELLED"), shift("2026-04-02", "ABSENT"), shift("2025-12-30")],
      entries: [],
      rates,
      now: NOW,
    });
    expect(s).toMatchObject({ shiftsDone: 2, shiftsUpcoming: 1, shiftsCancelled: 1, shiftsAbsent: 1 });
    expect(s.months[2]!.shifts).toBe(1);
    expect(s.months[5]!.shifts).toBe(1);
  });

  it("bara godkänd tid ger ersättning, med den timlön som gällde dagen", () => {
    const s = summarizeEmployeeYear({
      year: 2026,
      shifts: [],
      entries: [
        { workDate: "2026-04-30", approvedMinutes: 240 }, // 4 h × 120 kr
        { workDate: "2026-05-01", approvedMinutes: 90 }, // 1,5 h × 150 kr
        { workDate: "2026-05-02", approvedMinutes: null }, // ej godkänd
        { workDate: "2025-12-31", approvedMinutes: 600 }, // fel år
      ],
      rates,
      now: NOW,
    });
    expect(s.approvedMinutes).toBe(330);
    expect(s.compensationOre).toBe(48000 + 22500);
    expect(s.months[3]).toMatchObject({ approvedMinutes: 240, compensationOre: 48000 });
    expect(s.months[4]).toMatchObject({ approvedMinutes: 90, compensationOre: 22500 });
    expect(s.entriesMissingRate).toBe(0);
  });

  it("godkänd tid utan timlön räknas i timmar men inte i ersättning", () => {
    const s = summarizeEmployeeYear({ year: 2026, shifts: [], entries: [{ workDate: "2026-02-01", approvedMinutes: 60 }], rates: [], now: NOW });
    expect(s).toMatchObject({ approvedMinutes: 60, compensationOre: 0, entriesMissingRate: 1 });
  });
});
