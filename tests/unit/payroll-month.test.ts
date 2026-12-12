import { describe, expect, it } from "vitest";
import { type MonthEntry, monthProgress } from "@/domain/payroll-month";

const e = (o: Partial<MonthEntry> = {}): MonthEntry => ({ category: "GOLFSHOP", status: "PRELIMINARY", open: false, needsReview: false, ...o });
const ended = { monthEnded: true, locked: false };

describe("månadens arbetstid: vad är nästa steg", () => {
  it("räknar pass per grupp och vad som är godkänt, kan godkännas och måste granskas", () => {
    const p = monthProgress(
      [e(), e(), e({ status: "APPROVED" }), e({ category: "BOLLPLOCKARE", needsReview: true }), e({ category: "BOLLPLOCKARE", open: true }), e({ status: "VOID" }), e({ status: "ABSENT" })],
      ended,
    );
    expect(p).toMatchObject({ total: 5, golfshop: 3, bollplockare: 2, done: 1, toApprove: 2, needsReview: 1, ongoing: 1 });
  });

  it("först godkänna det som ser rätt ut, sedan granska, sedan stänga", () => {
    expect(monthProgress([e(), e({ needsReview: true })], ended).step).toBe("APPROVE");
    expect(monthProgress([e({ needsReview: true })], ended).step).toBe("REVIEW");
    expect(monthProgress([e({ open: true })], ended).step).toBe("REVIEW");
    expect(monthProgress([e({ status: "APPROVED" }), e({ status: "CORRECTED" })], ended).step).toBe("LOCK");
  });

  it("en månad som inte är slut kan inte stängas, och en tom eller stängd månad har inget att göra", () => {
    expect(monthProgress([e({ status: "APPROVED" })], { monthEnded: false, locked: false }).step).toBe("WAIT_MONTH_END");
    expect(monthProgress([], ended).step).toBe("EMPTY");
    expect(monthProgress([e()], { monthEnded: true, locked: true }).step).toBe("LOCKED");
  });
});

describe("pass som saknar tid", () => {
  it("en månad med pass utan tid kan inte stängas, även när allt annat är godkänt", () => {
    const done = [e({ status: "APPROVED" })];
    expect(monthProgress(done, { ...ended, missingTime: 2 })).toMatchObject({ missingTime: 2, step: "MISSING_TIME" });
    expect(monthProgress(done, { ...ended, missingTime: 0 }).step).toBe("LOCK");
  });
  it("syns även när det inte finns någon registrering alls (ett pass utan incheckning har ingen rad)", () => {
    expect(monthProgress([], { ...ended, missingTime: 1 }).step).toBe("MISSING_TIME");
  });
  it("tider att godkänna eller granska kommer före pass utan tid", () => {
    expect(monthProgress([e()], { ...ended, missingTime: 3 }).step).toBe("APPROVE");
    expect(monthProgress([e({ needsReview: true })], { ...ended, missingTime: 3 }).step).toBe("REVIEW");
  });
});
