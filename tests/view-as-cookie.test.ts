// Proves the "view as client" cookie and header rules in
// src/lib/view-as/cookie.ts, and the page rules while viewing
// (src/lib/auth/route-for.ts), without a browser or a database.
import { describe, expect, it, vi } from "vitest";
import {
  VIEW_AS_HEADER, encodeViewAsCookie, hasPassed, mmss, parseViewAsCookie, secondsLeft, viewAsCookieOptions, viewAsHeaders,
} from "../src/lib/view-as/cookie";
import { homeFor, routeFor, type AuthState } from "../src/lib/auth/route-for";

const ID = "e0000000-0000-4000-8000-0000000000a1";
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0);
const IN_30_MIN = NOW + 30 * 60 * 1000;

describe("view-as cookie", () => {
  it("round-trips the session id and end time (to the second)", () => {
    const value = encodeViewAsCookie(ID, IN_30_MIN + 999);
    expect(value).toBe(`${ID}.${IN_30_MIN / 1000}`);
    expect(parseViewAsCookie(value, NOW)).toEqual({ sessionId: ID, expiresAt: IN_30_MIN });
  });

  it("ignores a cookie past its end time", () => {
    const value = encodeViewAsCookie(ID, IN_30_MIN);
    expect(parseViewAsCookie(value, IN_30_MIN)).toBeNull();
    expect(parseViewAsCookie(value, IN_30_MIN + 1)).toBeNull();
    expect(parseViewAsCookie(value, IN_30_MIN - 1000)).not.toBeNull();
  });

  it("ignores missing or malformed values", () => {
    for (const bad of [undefined, null, "", ID, `${ID}.`, `${ID}.abc`, `not-a-uuid.${IN_30_MIN / 1000}`,
      `${ID}.${IN_30_MIN / 1000}.1`, `${ID}x.${IN_30_MIN / 1000}`, `${ID}.-5`]) {
      expect(parseViewAsCookie(bad, NOW), String(bad)).toBeNull();
    }
  });

  it("sends the x-view-as header only while the cookie is set and live", () => {
    const value = encodeViewAsCookie(ID, IN_30_MIN);
    expect(VIEW_AS_HEADER).toBe("x-view-as");
    expect(viewAsHeaders(value, NOW)).toEqual({ "x-view-as": ID });
    expect(viewAsHeaders(value, IN_30_MIN + 1)).toEqual({});
    expect(viewAsHeaders(undefined, NOW)).toEqual({});
    expect(viewAsHeaders("garbage", NOW)).toEqual({});
  });

  it("is a server-only cookie that expires with the session", () => {
    expect(viewAsCookieOptions(IN_30_MIN, NOW)).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 1800 });
    expect(viewAsCookieOptions(NOW - 5000, NOW).maxAge).toBe(0);
  });

  it("counts down in minutes and seconds", () => {
    expect(secondsLeft(IN_30_MIN, NOW)).toBe(1800);
    expect(secondsLeft(NOW - 1, NOW)).toBe(0);
    expect(mmss(1634)).toBe("27:14");
    expect(mmss(5)).toBe("00:05");
    expect(mmss(-3)).toBe("00:00");
    expect(hasPassed(new Date(NOW).toISOString(), NOW)).toBe(true);
    expect(hasPassed(new Date(IN_30_MIN).toISOString(), NOW)).toBe(false);
  });
});

describe("page rules while viewing as a client", () => {
  const superadmin: AuthState = { signedIn: true, staffRole: "superadmin", aal: "aal2", hasTwoFactor: true };
  const viewing: AuthState = { ...superadmin, viewingAs: true };

  it("opens the client's pages and makes the client's home the start page", () => {
    for (const p of ["/home", "/projects", "/projects/x", "/approvals", "/approvals/x", "/messages", "/messages/x", "/files"]) {
      expect(routeFor(p, viewing), p).toBeNull();
    }
    expect(homeFor(viewing)).toBe("/home");
    expect(routeFor("/sign-in", viewing)).toBe("/home");
  });

  it("sends team pages to the client's home, except the view-as page", () => {
    for (const p of ["/team", "/team/audit", "/team/leads", "/team/audit/export"]) expect(routeFor(p, viewing), p).toBe("/home");
    expect(routeFor("/team/view-as", viewing)).toBeNull();
  });

  it("changes nothing when not viewing", () => {
    expect(routeFor("/home", superadmin)).toBe("/team");
    expect(routeFor("/team/audit", superadmin)).toBeNull();
    expect(homeFor(superadmin)).toBe("/team");
  });

  it("still needs two-factor first", () => {
    const noCode: AuthState = { ...viewing, aal: "aal1" };
    expect(routeFor("/home", noCode)).toBe("/team/verify-2fa");
    expect(homeFor(noCode)).toBe("/team/verify-2fa");
  });
});

// ---------------------------------------------------------------------------
// The server's Supabase client (src/lib/supabase/server.ts) sends the header
// while the cookie is set and live, and not when asked to act as oneself.
// next/headers and @supabase/ssr are replaced by small stand-ins that record
// what the client was given.
// ---------------------------------------------------------------------------
const jar = new Map<string, string>();
const made: { global?: { headers?: Record<string, string> } }[] = [];
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ io: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: () => {},
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, _key: string, options: (typeof made)[number]) => {
    made.push(options);
    return {};
  },
}));

describe("server Supabase client", () => {
  it("adds x-view-as only while the view-as cookie is set and live", async () => {
    const { createClient } = await import("../src/lib/supabase/server");
    jar.clear();
    await createClient();
    expect(made.at(-1)?.global?.headers).toEqual({});

    jar.set("miodio_view_as", encodeViewAsCookie(ID, Date.now() + 60_000));
    await createClient();
    expect(made.at(-1)?.global?.headers).toEqual({ "x-view-as": ID });

    // Acting as oneself (starting or ending a session): no header.
    await createClient({ viewAs: false });
    expect(made.at(-1)?.global?.headers).toEqual({});

    // Past its end time: no header.
    jar.set("miodio_view_as", encodeViewAsCookie(ID, Date.now() - 1000));
    await createClient();
    expect(made.at(-1)?.global?.headers).toEqual({});
  });
});
