// The rules for pay.miodiollc.com (src/lib/pay-host.ts): it serves only the
// proposal and payment pages; everything else goes to the portal.
import { describe, expect, it } from "vitest";
import { payHostRedirect } from "@/lib/pay-host";

// The live setup: two addresses on one app.
const live = { PAY_URL: "https://pay.miodiollc.com", PORTAL_URL: "https://app.miodiollc.com" };

describe("pay.miodiollc.com", () => {
  it("serves the proposal link, its PDF, Verify and Terms", () => {
    for (const path of ["/o/abc123", "/o/abc123/pdf", "/verify", "/terms"]) {
      expect(payHostRedirect("pay.miodiollc.com", path, "", live)).toBeNull();
    }
  });

  it("keeps the query string on the link page (Stripe's return trip)", () => {
    expect(payHostRedirect("pay.miodiollc.com", "/o/abc", "?paid=cs_1", live)).toBeNull();
  });

  it("serves files such as icons and robots.txt", () => {
    for (const path of ["/robots.txt", "/manifest.webmanifest", "/icons/app-192.png", "/_next/static/x.js"]) {
      expect(payHostRedirect("pay.miodiollc.com", path, "", live)).toBeNull();
    }
  });

  it("sends every other page to the same page on the portal", () => {
    expect(payHostRedirect("pay.miodiollc.com", "/", "", live)).toBe("https://app.miodiollc.com/");
    expect(payHostRedirect("pay.miodiollc.com", "/sign-in", "?next=/home", live)).toBe("https://app.miodiollc.com/sign-in?next=/home");
    expect(payHostRedirect("pay.miodiollc.com", "/team/quotes", "", live)).toBe("https://app.miodiollc.com/team/quotes");
    expect(payHostRedirect("pay.miodiollc.com", "/api/help", "", live)).toBe("https://app.miodiollc.com/api/help");
  });

  it("does not mistake look-alike paths for pay pages", () => {
    expect(payHostRedirect("pay.miodiollc.com", "/orders", "", live)).toBe("https://app.miodiollc.com/orders");
    expect(payHostRedirect("pay.miodiollc.com", "/verifyx", "", live)).toBe("https://app.miodiollc.com/verifyx");
  });

  it("ignores letter case in the host", () => {
    expect(payHostRedirect("PAY.miodiollc.com", "/team", "", live)).toBe("https://app.miodiollc.com/team");
  });
});

describe("the portal's own address", () => {
  it("moves a proposal link to the pay address", () => {
    expect(payHostRedirect("app.miodiollc.com", "/o/abc", "?paid=cs_1", live)).toBe("https://pay.miodiollc.com/o/abc?paid=cs_1");
  });

  it("leaves every other page alone, Verify and Terms included", () => {
    for (const path of ["/", "/home", "/team", "/verify", "/terms"]) {
      expect(payHostRedirect("app.miodiollc.com", path, "", live)).toBeNull();
    }
  });

  it("leaves proposal links alone when PAY_URL is not set (a preview copy)", () => {
    expect(payHostRedirect("app.miodiollc.com", "/o/abc", "", { PORTAL_URL: "https://app.miodiollc.com" })).toBeNull();
  });

  it("leaves other addresses (Vercel previews) alone", () => {
    expect(payHostRedirect("miodio-portal-git-x.vercel.app", "/o/abc", "", live)).toBeNull();
  });
});

describe("one address for everything (the test site)", () => {
  it("splits nothing when PAY_URL and PORTAL_URL are the same address", () => {
    const one = { PAY_URL: "https://miodio-portal-staging.vercel.app", PORTAL_URL: "https://miodio-portal-staging.vercel.app/" };
    expect(payHostRedirect("miodio-portal-staging.vercel.app", "/team", "", one)).toBeNull();
    expect(payHostRedirect("miodio-portal-staging.vercel.app", "/o/abc", "", one)).toBeNull();
  });
});
