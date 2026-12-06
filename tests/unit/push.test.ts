import { describe, expect, it } from "vitest";
import { deviceLabel, isAllowedPushEndpoint, isValidPushKeys, pushPayload } from "@/domain/push";

const P256 = Buffer.alloc(65, 4).toString("base64url");
const AUTH = Buffer.alloc(16, 1).toString("base64url");

describe("webbpush", () => {
  it("godtar bara kända push-tjänster över https", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/QW", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-db5p.notify.windows.com/w/?token=1"]) expect(isAllowedPushEndpoint(ok)).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://localhost/x", "https://169.254.169.254/latest", "inte en adress", `https://fcm.googleapis.com/${"a".repeat(1000)}`]) {
      expect(isAllowedPushEndpoint(bad)).toBe(false);
    }
  });

  it("kontrollerar nycklarnas längd och format", () => {
    expect(isValidPushKeys({ p256dh: P256, auth: AUTH })).toBe(true);
    expect(isValidPushKeys({ p256dh: AUTH, auth: AUTH })).toBe(false);
    expect(isValidPushKeys({ p256dh: P256, auth: "<script>" })).toBe(false);
  });

  it("kort enhetsnamn och innehåll som går via notislänken", () => {
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1")).toBe("iPhone");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14) AppleWebKit Chrome/120 Mobile Safari/537.36")).toBe("Chrome på Android");
    expect(deviceLabel(null)).toBe("Okänd enhet");
    expect(pushPayload({ id: "n1", title: "Nytt ledigt pass", body: null })).toEqual({ title: "Nytt ledigt pass", body: "", url: "/notiser/n1", tag: "n1" });
  });
});
