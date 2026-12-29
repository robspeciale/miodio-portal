// Tests for "confirm it's you" (src/lib/auth/fresh.ts): when a change to an
// account's security needs a new proof first, and where it may lead.
import { describe, expect, it } from "vitest";
import { editPath, isFresh, needsConfirm, pendingEmailChange, readEdit } from "../src/lib/auth/fresh";

const NOW = Date.parse("2026-12-29T12:00:00Z");
// A sign-in token's list of proofs: [method, minutes ago].
const claims = (...proofs: [string, number][]) => ({
  amr: proofs.map(([method, minutes]) => ({ method, timestamp: NOW / 1000 - minutes * 60 })),
});

describe("isFresh", () => {
  it("accepts any sign-in from the last 15 minutes when there is no second step", () => {
    for (const method of ["password", "otp", "oauth", "passkey"]) expect(isFresh(claims([method, 14]), false, NOW)).toBe(true);
    expect(isFresh(claims(["password", 16]), false, NOW)).toBe(false);
  });
  it("wants the second step itself when the person has one", () => {
    expect(isFresh(claims(["password", 1]), true, NOW)).toBe(false);
    expect(isFresh(claims(["password", 1], ["totp", 20]), true, NOW)).toBe(false);
    expect(isFresh(claims(["password", 90], ["totp", 5]), true, NOW)).toBe(true);
    expect(isFresh(claims(["password", 90], ["mfa/webauthn", 5]), true, NOW)).toBe(true);
  });
  it("refuses missing, odd and far-future proofs", () => {
    for (const bad of [null, undefined, {}, { amr: "password" }, { amr: ["password"] }, { amr: [{ method: "password", timestamp: "now" }] }]) {
      expect(isFresh(bad as never, false, NOW)).toBe(false);
    }
    expect(isFresh(claims(["password", -30]), false, NOW)).toBe(false);
  });
});

describe("needsConfirm", () => {
  it("lets a new team member set up two-step verification without the check page (it would be closed to them)", () => {
    expect(needsConfirm(claims(["password", 60]), { staffRole: "manager", hasTwoFactor: false }, NOW)).toBe(false);
    expect(needsConfirm(claims(["password", 60]), { staffRole: "manager", hasTwoFactor: true }, NOW)).toBe(true);
    expect(needsConfirm(claims(["password", 60]), { staffRole: null, hasTwoFactor: false }, NOW)).toBe(true);
  });
});

describe("where the check leads", () => {
  it("knows only its own words, never an address", () => {
    expect(readEdit("email")).toBe("email");
    for (const bad of ["https://evil.test", "/team", "", undefined, ["email"], "constructor"]) expect(readEdit(bad)).toBeNull();
    expect(editPath("password")).toBe("/auth/set-password?from=security");
    expect(editPath("email")).toBe("/account/security?edit=email");
    expect(editPath(null)).toBe("/account/security?edit=manage");
  });
});

describe("pendingEmailChange", () => {
  it("shows the new address for an hour", () => {
    const sent = (minutes: number) => ({ new_email: "new@example.test", email_change_sent_at: new Date(NOW - minutes * 60_000).toISOString() });
    expect(pendingEmailChange(sent(59), NOW)).toBe("new@example.test");
    expect(pendingEmailChange(sent(61), NOW)).toBeNull();
    expect(pendingEmailChange({}, NOW)).toBeNull();
  });
});
