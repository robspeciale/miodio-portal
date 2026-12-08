// Invitation link secrets (src/lib/invitations/token.ts).
import { describe, expect, it } from "vitest";
import { INVITE_TOKEN, hashInviteToken, inviteTokenFromUrl, newInviteToken } from "../src/lib/invitations/token";

describe("invitation tokens", () => {
  it("are random, URL-safe and 43 characters long; only the SHA-256 fingerprint is stored", () => {
    const a = newInviteToken();
    expect(a).toMatch(INVITE_TOKEN);
    expect(newInviteToken()).not.toBe(a);
    expect(hashInviteToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInviteToken(a)).toBe(hashInviteToken(a));
  });

  it("are read back only from an exact /invite/<token> address", () => {
    const token = newInviteToken();
    expect(inviteTokenFromUrl(`https://app.miodiollc.com/invite/${token}`)).toBe(token);
    expect(inviteTokenFromUrl(`http://localhost:3000/invite/${token}`)).toBe(token);
    expect(inviteTokenFromUrl("http://app.miodio.test:3000")).toBeNull();            // invites without one
    expect(inviteTokenFromUrl(`https://app.miodiollc.com/invite/${token}/x`)).toBeNull();
    expect(inviteTokenFromUrl(`https://app.miodiollc.com/invite/short`)).toBeNull();
    expect(inviteTokenFromUrl("not a url")).toBeNull();
    expect(inviteTokenFromUrl(null)).toBeNull();
  });
});
