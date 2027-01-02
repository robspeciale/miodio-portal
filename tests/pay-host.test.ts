// The rule for the old address pay.miodiollc.com (src/lib/pay-host.ts):
// everything asked for there goes to the same page on the portal.
import { describe, expect, it } from "vitest";
import { payHostRedirect } from "@/lib/pay-host";

const portal = "https://app.miodiollc.com";

describe("pay.miodiollc.com", () => {
  it("sends every page to the same page on the portal, with its query string", () => {
    expect(payHostRedirect("pay.miodiollc.com", "/", "", portal)).toBe("https://app.miodiollc.com/");
    expect(payHostRedirect("pay.miodiollc.com", "/terms", "", portal)).toBe("https://app.miodiollc.com/terms");
    expect(payHostRedirect("pay.miodiollc.com", "/sign-up", "", portal)).toBe("https://app.miodiollc.com/sign-up");
    expect(payHostRedirect("pay.miodiollc.com", "/o/abc", "?paid=cs_1", portal)).toBe("https://app.miodiollc.com/o/abc?paid=cs_1");
    expect(payHostRedirect("pay.miodiollc.com", "/api/help", "", portal)).toBe("https://app.miodiollc.com/api/help");
  });

  it("ignores letter case, and works without the PORTAL_URL setting", () => {
    expect(payHostRedirect("PAY.miodiollc.com", "/verify", "", undefined)).toBe("https://app.miodiollc.com/verify");
  });

  it("never redirects anywhere else: the portal, the test site, previews", () => {
    for (const host of ["app.miodiollc.com", "miodio-portal-staging.vercel.app", "127.0.0.1:3000", ""]) {
      expect(payHostRedirect(host, "/o/abc", "", portal)).toBeNull();
    }
  });
});
