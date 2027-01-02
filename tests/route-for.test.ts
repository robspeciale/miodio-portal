// Proves the page rules in src/lib/auth/route-for.ts without a browser:
// for each kind of person and each page, where do they end up?
import { describe, expect, it } from "vitest";
import { homeFor, routeFor, safeReturnPath, type AuthState } from "../src/lib/auth/route-for";
import { readPortalClaims } from "../src/lib/auth/claims";
import { TERMS_VERSION } from "../src/lib/terms/rules";

const signedOut: AuthState = { signedIn: false, staffRole: null, aal: null, hasTwoFactor: false };
// Clients: without an app; with an app but no code entered yet; with the code entered.
const client: AuthState = { signedIn: true, staffRole: null, aal: "aal1", hasTwoFactor: false };
const clientNeedsCode: AuthState = { ...client, hasTwoFactor: true };
const clientWith2fa: AuthState = { ...client, aal: "aal2", hasTwoFactor: true };
// Team members in each two-factor situation (superadmin, admin and manager alike).
const staffNoApp = (role: AuthState["staffRole"] = "superadmin"): AuthState =>
  ({ signedIn: true, staffRole: role, aal: "aal1", hasTwoFactor: false });
const staffNeedsCode = (role: AuthState["staffRole"] = "superadmin"): AuthState =>
  ({ signedIn: true, staffRole: role, aal: "aal1", hasTwoFactor: true });
const staffDone = (role: AuthState["staffRole"] = "superadmin"): AuthState =>
  ({ signedIn: true, staffRole: role, aal: "aal2", hasTwoFactor: true });

describe("routeFor", () => {
  describe("signed-out visitors", () => {
    it("are sent to sign-in from every private page", () => {
      for (const p of ["/team", "/team/setup-2fa", "/team/verify-2fa", "/team/x", "/home", "/home/x",
        "/account", "/account/security", "/auth/set-password", "/projects", "/projects/abc",
        "/approvals", "/approvals/x", "/messages", "/messages/x", "/files", "/alerts", "/team/alerts",
        "/help", "/help/pay-an-invoice"]) {
        expect(routeFor(p, signedOut), p).toBe("/sign-in");
      }
    });

    it("can open sign-in, sign-up and the sign-in link handler", () => {
      expect(routeFor("/sign-in", signedOut)).toBeNull();
      expect(routeFor("/sign-up", signedOut)).toBeNull();
      expect(routeFor("/auth/callback", signedOut)).toBeNull();
    });

    it("are not confused by look-alike paths", () => {
      expect(routeFor("/teams", signedOut)).toBeNull();
      expect(routeFor("/homepage", signedOut)).toBeNull();
      expect(routeFor("/projectsx", signedOut)).toBeNull();
    });
  });

  describe("clients", () => {
    it("are sent from team pages to their home", () => {
      for (const p of ["/team", "/team/setup-2fa", "/team/verify-2fa", "/team/x"]) {
        expect(routeFor(p, client), p).toBe("/home");
        expect(routeFor(p, clientWith2fa), p).toBe("/home");
      }
    });

    it("open their home and account security, with or without two-factor", () => {
      for (const s of [client, clientWith2fa]) {
        expect(routeFor("/home", s)).toBeNull();
        expect(routeFor("/account/security", s)).toBeNull();
        expect(routeFor("/auth/set-password", s)).toBeNull();
      }
    });

    it("open every section of the client portal", () => {
      for (const p of ["/projects", "/projects/abc", "/approvals", "/messages", "/files", "/alerts", "/help", "/help/x"]) {
        expect(routeFor(p, client), p).toBeNull();
        expect(routeFor(p, clientWith2fa), p).toBeNull();
        expect(routeFor(p, clientNeedsCode), p).toBe("/account/verify-2fa");
      }
    });

    it("go from sign-in (or sign-up) to their home", () => {
      expect(routeFor("/sign-up", client)).toBe("/home");
      expect(routeFor("/sign-in", client)).toBe("/home");
      expect(routeFor("/sign-in", clientWith2fa)).toBe("/home");
    });

    it("who added an app must enter the code before their pages open", () => {
      for (const p of ["/home", "/account/security", "/sign-in", "/approvals", "/messages/x"]) {
        expect(routeFor(p, clientNeedsCode), p).toBe("/account/verify-2fa");
      }
      expect(routeFor("/account/verify-2fa", clientNeedsCode)).toBeNull();
      expect(routeFor("/team", clientNeedsCode)).toBe("/account/verify-2fa");
    });

    it("cannot open the code page when there is no code to enter", () => {
      expect(routeFor("/account/verify-2fa", client)).toBe("/home");
      expect(routeFor("/account/verify-2fa", clientWith2fa)).toBe("/home");
    });
  });

  describe("team members without an authenticator app", () => {
    it("must set one up before any team page, and cannot skip it", () => {
      for (const role of ["superadmin", "admin", "manager"] as const) {
        for (const p of ["/team", "/team/x", "/team/verify-2fa", "/account/verify-2fa", "/home", "/account/security"]) {
          expect(routeFor(p, staffNoApp(role)), `${role} ${p}`).toBe("/team/setup-2fa");
        }
        expect(routeFor("/team/setup-2fa", staffNoApp(role))).toBeNull();
      }
    });

    it("go from sign-in straight to setup", () => {
      expect(routeFor("/sign-in", staffNoApp())).toBe("/team/setup-2fa");
    });

    it("can still set their password first (invite link)", () => {
      expect(routeFor("/auth/set-password", staffNoApp())).toBeNull();
    });
  });

  describe("team members with an app who have not entered the code yet", () => {
    it("must enter the code before any team page", () => {
      for (const role of ["superadmin", "admin", "manager"] as const) {
        for (const p of ["/team", "/team/x", "/team/setup-2fa", "/account/verify-2fa", "/home", "/account/security"]) {
          expect(routeFor(p, staffNeedsCode(role)), `${role} ${p}`).toBe("/team/verify-2fa");
        }
        expect(routeFor("/team/verify-2fa", staffNeedsCode(role))).toBeNull();
      }
    });

    it("go from sign-in to the code page", () => {
      expect(routeFor("/sign-in", staffNeedsCode())).toBe("/team/verify-2fa");
    });
  });

  describe("team members after two-factor", () => {
    it("open the team dashboard and account security", () => {
      expect(routeFor("/team", staffDone())).toBeNull();
      expect(routeFor("/team/anything", staffDone())).toBeNull();
      expect(routeFor("/account/security", staffDone())).toBeNull();
    });

    it("are sent from the setup and code pages, the client home and sign-in to the dashboard", () => {
      for (const p of ["/team/setup-2fa", "/account/verify-2fa", "/home", "/sign-in",
        "/projects", "/projects/abc", "/approvals", "/messages", "/files", "/alerts", "/help"]) {
        expect(routeFor(p, staffDone()), p).toBe("/team");
      }
    });

    it("may open the code page again, for a fresh code before revealing a saved login", () => {
      for (const role of ["superadmin", "admin", "manager"] as const) {
        expect(routeFor("/team/verify-2fa", staffDone(role)), role).toBeNull();
      }
    });
  });

  it("homeFor gives each person's start page", () => {
    expect(homeFor(client)).toBe("/home");
    expect(homeFor(clientNeedsCode)).toBe("/account/verify-2fa");
    expect(homeFor(clientWith2fa)).toBe("/home");
    expect(homeFor(staffNoApp())).toBe("/team/setup-2fa");
    expect(homeFor(staffNeedsCode())).toBe("/team/verify-2fa");
    expect(homeFor(staffDone())).toBe("/team");
  });
});

describe("clients who have not accepted the Terms", () => {
  const due: AuthState = { ...client, termsDue: true };

  it("go to the Terms page from every private page, and from sign-in", () => {
    for (const p of ["/home", "/projects/abc", "/account/security", "/team", "/sign-in", "/sign-up"]) {
      expect(routeFor(p, due), p).toBe("/account/accept-terms");
    }
    expect(routeFor("/account/accept-terms", due)).toBeNull();
  });

  it("can still read the Terms, set a password and open an invitation", () => {
    for (const p of ["/terms", "/auth/set-password", "/invite/abc", "/o/abc"]) expect(routeFor(p, due), p).toBeNull();
  });

  it("enter their two-factor code first", () => {
    expect(homeFor({ ...clientNeedsCode, termsDue: true })).toBe("/account/verify-2fa");
    expect(homeFor({ ...clientWith2fa, termsDue: true })).toBe("/account/accept-terms");
  });

  it("do not see the page again once they accepted", () => {
    expect(routeFor("/account/accept-terms", client)).toBe("/home");
    expect(routeFor("/account/accept-terms", staffDone())).toBe("/team");
    expect(routeFor("/account/accept-terms", signedOut)).toBe("/sign-in");
  });
});

describe("readPortalClaims", () => {
  it("reads the team role, two-factor status and assurance level from a token", () => {
    expect(readPortalClaims({ aal: "aal2", portal: { staff_role: "manager", has_2fa: true } }))
      .toEqual({ staffRole: "manager", hasTwoFactor: true, aal: "aal2", termsDue: false });
  });

  it("treats anything missing or unexpected as a client without two-factor", () => {
    expect(readPortalClaims(null)).toEqual({ staffRole: null, hasTwoFactor: false, aal: null, termsDue: false });
    expect(readPortalClaims({ aal: "aal9", portal: { staff_role: "owner", has_2fa: "yes" } }))
      .toEqual({ staffRole: null, hasTwoFactor: false, aal: null, termsDue: true });
  });

  it("asks clients for the Terms until their token says they accepted them; the team never", () => {
    const withTerms = (terms: unknown, staff_role: string | null = null) =>
      readPortalClaims({ aal: "aal1", portal: { staff_role, has_2fa: false, terms } }).termsDue;
    expect(withTerms(null)).toBe(true);
    expect(withTerms(undefined)).toBe(true); // a token from before the Terms box existed
    expect(withTerms(TERMS_VERSION)).toBe(false);
    expect(withTerms(null, "admin")).toBe(false);
  });
});

describe("safeReturnPath (where the code page may send someone back to)", () => {
  it("accepts plain team pages", () => {
    expect(safeReturnPath("/team/clients/a0000000-0000-4000-8000-00000000000a/vault"))
      .toBe("/team/clients/a0000000-0000-4000-8000-00000000000a/vault");
  });
  it("refuses anything else", () => {
    for (const bad of [undefined, 42, "", "/team", "/home", "https://evil.example/team/x", "//evil.example/team/x",
      "/team/../home", "/team/x?y=1", "/team/x#y", "/team\\x", "/team//x", `/team/${"a".repeat(400)}`]) {
      expect(safeReturnPath(bad), String(bad)).toBeNull();
    }
  });
});
