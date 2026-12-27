import { describe, expect, it } from "vitest";
import { EMAIL_NOTIFICATION_TYPES, buildNotificationEmail, isValidSender } from "@/domain/email";
import { emailConfig } from "@/server/services/email";

describe("mejl om notiser", () => {
  it("mejlar bara nytt schema (inget annat av sig självt)", () => {
    expect([...EMAIL_NOTIFICATION_TYPES]).toEqual(["SCHEDULE_PUBLISHED"]);
  });

  it("bygger ett mejl med länk till systemet, utan passtider, och skyddar mot html och radbrytningar", () => {
    const m = buildNotificationEmail({ firstName: "Ada", title: "Nytt schema för december 2026: 5 pass publicerade\r\nBcc: x@y.se", body: "Se <b>schemat</b>", url: "https://golf.example.se/notiser/abc" });
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain("Hej Ada,");
    expect(m.text).toContain("https://golf.example.se/notiser/abc");
    expect(m.text).toContain("visar inte vilka tider");
    expect(m.html).toContain("&lt;b&gt;schemat&lt;/b&gt;");
    expect(m.html).not.toContain("<b>schemat</b>");
  });

  it("hälsar utan namn när namn saknas", () => {
    expect(buildNotificationEmail({ firstName: null, title: "T", body: null, url: "https://x.se/n" }).text.startsWith("Hej,")).toBe(true);
  });

  it("godtar rimliga avsändare men inte radbrytningar eller trasiga adresser", () => {
    for (const ok of ["schema@golfcenter.se", "Golf Admin <schema@golfcenter.se>"]) expect(isValidSender(ok)).toBe(true);
    for (const bad of ["", "inte en adress", "a@b", "x@y.se\nBcc: z@y.se", "<>"]) expect(isValidSender(bad)).toBe(false);
  });
});

describe("mejlinställningar", () => {
  const base = { EMAIL_NOTIFICATIONS_ENABLED: "true", SMTP_HOST: "smtp.example.se", EMAIL_FROM: "Golf Admin <schema@example.se>" } as Record<string, string | undefined>;

  it("är av om det inte uttryckligen slagits på eller om något saknas", () => {
    expect(emailConfig({ ...base, EMAIL_NOTIFICATIONS_ENABLED: "false" })).toBeNull();
    expect(emailConfig({ ...base, EMAIL_NOTIFICATIONS_ENABLED: undefined })).toBeNull();
    expect(emailConfig({ ...base, SMTP_HOST: "" })).toBeNull();
    expect(emailConfig({ ...base, EMAIL_FROM: "fel" })).toBeNull();
    expect(emailConfig({ ...base, SMTP_PORT: "abc" })).toBeNull();
    expect(emailConfig({ ...base, SMTP_USER: "u" })).toBeNull(); // användarnamn utan lösenord
  });

  it("läser port och kryptering", () => {
    expect(emailConfig(base)).toMatchObject({ port: 587, secure: false, user: null });
    expect(emailConfig({ ...base, SMTP_PORT: "465" })).toMatchObject({ port: 465, secure: true });
    expect(emailConfig({ ...base, SMTP_USER: "u", SMTP_PASSWORD: "p" })).toMatchObject({ user: "u", password: "p" });
  });
});
