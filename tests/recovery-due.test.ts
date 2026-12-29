// When does someone get a new set of recovery codes? A new set cancels the
// saved one, so it must only happen when it is really needed.
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { recoveryCodesDue } from "@/lib/recovery/due";

// A pretend Supabase client: one verified app (or none), and a set of codes.
function person(total: number, remaining: number, { apps = 1, broken = false } = {}) {
  const all = Array.from({ length: apps }, (_, i) => ({ id: `f${i}`, factor_type: "totp", status: "verified", created_at: new Date().toISOString() }));
  return {
    auth: { mfa: { listFactors: async () => ({ data: { all } }) } },
    rpc: () => ({ single: async () => (broken ? { data: null, error: { code: "x" } } : { data: { total, remaining }, error: null }) }),
  } as unknown as Parameters<typeof recoveryCodesDue>[0];
}

describe("recoveryCodesDue", () => {
  it("due with no codes yet, and after one was used", async () => {
    expect(await recoveryCodesDue(person(0, 0))).toBe(true);
    expect(await recoveryCodesDue(person(10, 9))).toBe(true);
  });
  it("a full saved set stays, even when the app is newer than the codes", async () => {
    // (They added a second app and removed the first: no recovery happened.)
    expect(await recoveryCodesDue(person(10, 10))).toBe(false);
  });
  it("never says yes when it cannot find out", async () => {
    expect(await recoveryCodesDue(person(10, 9, { broken: true }))).toBeNull();
    expect(await recoveryCodesDue(person(10, 10, { apps: 0 }))).toBeNull();
  });
});
