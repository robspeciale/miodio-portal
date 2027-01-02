// Booking from the website's "Book a call" button, without chatting first:
// the routes start a chat for the visitor, and hand its id back for the next try.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ coming: [] as object[], started: [] as unknown[][], billing: true }));
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/lib/capture/turnstile", () => ({ verifyTurnstile: async () => true }));
vi.mock("@/lib/intake/visitor", () => ({ visitorFrom: async () => "user-1" }));
vi.mock("@/lib/billing/config", () => ({ isBillingConfigured: () => state.billing }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    // Every filter of the bookings question just answers itself; the end gives the rows.
    const bookings: Record<string, unknown> = {};
    for (const step of ["select", "eq", "in", "ilike", "gt"]) bookings[step] = () => bookings;
    bookings.limit = async () => ({ data: state.coming, error: null });
    return { rpc: async () => ({ data: true, error: null }), from: () => bookings };
  },
}));
const book = vi.hoisted(() => vi.fn<(input: object) => Promise<object>>(async () => ({ status: "booked", reply: "ok", startsAt: "2027-01-05T15:00:00.000Z" })));
const hold = vi.hoisted(() => vi.fn<(input: object) => Promise<object>>(async () => ({ status: "pay", reply: "ok", payUrl: "https://pay.test", startsAt: "2027-01-05T15:00:00.000Z" })));
vi.mock("@/lib/intake/book", () => ({ bookPlanReview: book }));
vi.mock("@/lib/intake/session", () => ({ startSession: hold }));
vi.mock("@/lib/intake/pay-store", () => ({ realSessionDeps: () => ({}) }));
const listed = (key: string, priceCents: number) => ({ key, priceCents });
vi.mock("@/lib/intake/store", () => ({
  check: (r: { data: unknown }) => r.data,
  realBookDeps: () => ({}),
  supabaseIntakeStore: () => ({
    startSession: async (...a: unknown[]) => { state.started.push(a); return NEW; },
    loadOffers: async () => [listed("clarity_remote", 150000), listed("clarity_onsite", 150000), listed("onsite_travel", 100000)],
  }),
}));

import { POST as bookRoute } from "../src/app/api/intake/book/route";
import { POST as sessionRoute } from "../src/app/api/intake/session/route";
import { sessionPrices } from "../src/lib/intake/no-chat";

const NEW = "50000000-0000-4000-8000-000000000009", OLD = "50000000-0000-4000-8000-000000000001";
const who = { start: "2027-01-05T15:00:00.000Z", name: "Ana Diaz", email: "ana@example.test", timeZone: "America/Chicago", turnstileToken: "token" };
const send = async (route: typeof bookRoute, body: object) =>
  (await route(new Request("https://portal.test/api", { method: "POST", headers: { origin: "https://miodiollc.com", "content-type": "application/json" }, body: JSON.stringify(body) }))).json();

describe("booking without a chat", () => {
  beforeEach(() => { state.coming = []; state.started = []; state.billing = true; book.mockClear(); hold.mockClear(); });

  it("starts a chat for them, with where they came from, and gives its id back", async () => {
    expect(await send(bookRoute, { ...who, referralCode: "ana-7", trafficSource: { utm_source: "google" } }))
      .toMatchObject({ ok: true, status: "booked", intakeSessionId: NEW });
    expect(state.started).toEqual([["user-1", "ana-7", { utm_source: "google" }]]);
    expect(book.mock.calls[0][0]).toMatchObject({ intakeSessionId: NEW, userId: "user-1" });
  });

  it("works the same for a paid Strategy Session, which needs nothing but the chat", async () => {
    expect(await send(sessionRoute, { turnstileToken: "token", place: "remote" })).toMatchObject({ status: "pay", intakeSessionId: NEW });
    expect(hold.mock.calls[0][0]).toMatchObject({ intakeSessionId: NEW, place: "remote" });
  });

  it("an address with a call coming up gets no second one, and no chat is started", async () => {
    state.coming = [{ id: "b1" }];
    expect(await send(bookRoute, who)).toMatchObject({ ok: true, status: "already" });
    expect(state.started).toEqual([]);
    expect(book).not.toHaveBeenCalled();
  });

  it("a visitor with a chat keeps it", async () => {
    state.coming = [{ id: "b1" }]; // their own chat answers for itself (one call per chat)
    expect(await send(bookRoute, { ...who, intakeSessionId: OLD })).toMatchObject({ status: "booked", intakeSessionId: OLD });
    expect(state.started).toEqual([]);
  });

  it("the session has a price only while it can be paid for", async () => {
    expect(await sessionPrices({} as never)).toEqual({ remoteCents: 150000, onsiteCents: 250000 });
    state.billing = false;
    expect(await sessionPrices({} as never)).toBeNull();
  });
});
