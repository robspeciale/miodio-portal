// The end of the chat (Rob, 2026-12-29): start with a service and pay, or book
// and pay for a Strategy Session. The database part is tested in
// tests/db/pay-or-book.test.ts, and Stripe's part in tests/billing-webhook.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatTurn, type SessionRow, type TranscriptEntry } from "@/lib/intake/chat";
import { checkoutFor, type Shop } from "@/lib/intake/checkout";
import { buyService, BUY_WORDS, type BuyDeps, type Purchase } from "@/lib/intake/buy";
import { holdSession, type CurrentSession, type SessionDeps } from "@/lib/intake/session";
import type { BookedReview, SessionTimes } from "@/lib/intake/calendar";
import { catalogText, listedCents, type OfferInfo } from "@/lib/intake/format";
import { CHAT_CLOSING_PAY, LAST_AI_MESSAGE } from "@/lib/intake/pace";
import { parseBuy, parseSession } from "@/lib/intake/validate";

const SESSION = "50000000-0000-4000-8000-000000000001";
const T1 = "2027-01-05T15:00:00.000Z", T2 = "2027-01-05T19:00:00.000Z";
const listed = (key: string, name: string, priceCents: number) => ({ key, name, description: null, pricing: "listed", priceCents, allowedCents: [priceCents] }) as OfferInfo;
const OFFERS = [
  listed("mcc_starter", "MioDio Command Center Starter", 250000), listed("mcc_full", "MioDio Command Center Full", 500000),
  { key: "ai_fibers", name: "AI Fibers", description: null, pricing: "quoted", priceCents: null, allowedCents: [] } as OfferInfo,
  listed("clarity_remote", "Strategy Session, remote", 150000), listed("clarity_onsite", "Strategy Session, onsite", 150000),
  listed("onsite_travel", "Onsite", 100000),
];
const TIMES: SessionTimes = { remote: [T1, T2], onsite: [T2] };
const SHOP: Shop = {
  canBuy: true, buyable: [{ key: "mcc_starter", depositPercent: 50 }, { key: "mcc_full", depositPercent: 50 }],
  minutes: { remote: 90, onsite: 180 }, times: TIMES, list: null,
};
const row = (extra: Partial<SessionRow> = {}): SessionRow => ({
  id: SESSION, user_id: "user-1", org_id: null, chat_mode: "ai", ai_conversation_id: null, transcript: [], has_budget: false,
  review_starts_at: null, contact_left: false, ...extra,
});
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("what the page may offer", () => {
  it("a Command Center plan: both sizes with their deposit, the planned one marked, and the session at Rob's prices", () => {
    expect(checkoutFor(SHOP, OFFERS, ["mcc_starter"])).toEqual({
      order: null,
      buy: [
        { offer: "mcc_starter", name: "MioDio Command Center Starter", listedPriceCents: 250000, depositCents: 125000, recommended: true },
        { offer: "mcc_full", name: "MioDio Command Center Full", listedPriceCents: 500000, depositCents: 250000, recommended: false },
      ],
      session: { remoteCents: 150000, onsiteCents: 250000, remoteMinutes: 90, onsiteMinutes: 180, times: TIMES },
    });
  });

  it("AI Fibers never get a price or a buy button: the session is the way", () => {
    const out = checkoutFor(SHOP, OFFERS, ["ai_fibers"]);
    expect(out?.buy).toEqual([]);
    expect(out?.session?.remoteCents).toBe(150000);
    expect(JSON.stringify(out)).not.toContain("ai_fibers");
  });

  it("no signature to send agreements with: only the session", () => {
    expect(checkoutFor({ ...SHOP, canBuy: false }, OFFERS, ["mcc_full"])?.buy).toEqual([]);
  });

  it("the AI hears one onsite price, and may say it", () => {
    const text = catalogText(OFFERS);
    expect(text).toMatch(/clarity_onsite: .*Listed price: \$2,500\./);
    expect(text).not.toContain("onsite_travel");
    expect(listedCents(OFFERS)).toContain(250000);
  });
});

describe("a chat turn", () => {
  const PLAN = { items: [{ offer: "mcc_starter", does: ["Drafts your quotes"] }], verify: [] };
  const run = async (session: SessionRow, data: object, shop: Shop | null = SHOP) => {
    let heard = "";
    const result = await chatTurn({
      intakeSessionId: SESSION, message: "Love it", answers: null, budget: null, recommendations: null, referralCode: null,
      trafficSource: null, turnstileToken: "t", userId: "user-1",
    }, {
      store: {
        loadSession: async () => session, startSession: async () => SESSION, saveTurn: async () => {}, savePlan: async () => "plan-1",
        planId: async () => null, loadOffers: async () => OFFERS, loadPrompt: async () => ({ version: 7, body: "RULES" }), audit: async () => {},
      },
      runAi: async (input) => {
        heard = input.messages.map((m) => String(m.content)).join("\n");
        return { text: "Your plan is below.\n```json\n" + JSON.stringify(data) + "\n```" } as never;
      },
      scheduleBrief: vi.fn(), openTimes: async () => [T1], shop: async () => shop,
    });
    return { result, heard };
  };

  it("the plan comes with both ways to go on, and the AI is told so", async () => {
    const { result, heard } = await run(row(), { plan: PLAN });
    expect(result).toMatchObject({ offerBooking: true, bookingTimes: [T1], checkout: { buy: [{ offer: "mcc_starter", recommended: true }, {}] } });
    expect(heard).toContain("they can pay online");
  });

  it("without Stripe the chat ends as it did before", async () => {
    const { result, heard } = await run(row(), { plan: PLAN }, null);
    expect(result).toMatchObject({ offerBooking: true, bookingTimes: [T1] });
    expect(result).not.toHaveProperty("checkout");
    expect(heard).not.toContain("pay online");
  });

  it("nothing more is offered once a session is paid", async () => {
    const { result, heard } = await run(row({ paid_session_at: T1 }), { plan: PLAN });
    expect(result).not.toHaveProperty("offerBooking");
    expect(heard).toContain("Strategy Session is paid");
  });

  it("a very long chat closes with the same choices", async () => {
    const transcript: TranscriptEntry[] = Array.from({ length: LAST_AI_MESSAGE }, () => ({ role: "user", text: "x", at: "t" }));
    const { result } = await run(row({ transcript }), {});
    expect(result).toMatchObject({ reply: CHAT_CLOSING_PAY, checkout: { session: { onsiteCents: 250000 } } });
  });
});

describe("holding a Strategy Session", () => {
  const input = {
    intakeSessionId: SESSION, start: T1, place: "remote" as const, address: null, name: "Ana Diaz", email: "ana@example.test",
    timeZone: "America/New_York", userId: "user-1",
  };
  const booking: BookedReview = { uid: "a".repeat(32), eventTypeId: "portal", starts: T1, ends: "2027-01-05T16:30:00.000Z", hostEmail: "h@example.test", hostName: "Host" };
  function setup({ session = row(), current = null as CurrentSession | null, times = TIMES as SessionTimes | null } = {}) {
    const lines: TranscriptEntry[] = [];
    const deps = {
      store: {
        loadSession: vi.fn(async (): Promise<SessionRow | null> => session),
        saveTurn: vi.fn(async (_s: string, _u: string, c: { entries: TranscriptEntry[] }) => { lines.push(...c.entries); }),
        current: vi.fn(async () => current), hold: vi.fn(async () => "booking-1"),
      },
      calendar: {
        sessionTimes: vi.fn(async () => times),
        book: vi.fn(async (_r: unknown, save: (b: BookedReview) => Promise<unknown>) => ({ ok: true as const, booking, saved: await save(booking) })) as never as SessionDeps["calendar"]["book"],
      },
      payUrl: vi.fn(async (id: string) => `https://checkout.stripe.test/${id}`), letGo: vi.fn(async () => true), scheduleBrief: vi.fn(),
    } satisfies SessionDeps;
    return { deps, lines };
  }
  const held: CurrentSession = { bookingId: "old", place: "remote", starts: T1, email: input.email, name: input.name, address: null, paid: false };

  it("holds the time, opens Stripe's page and never says it is booked", async () => {
    const { deps, lines } = setup();
    const out = await holdSession(input, deps);
    expect(out).toMatchObject({ status: "pay", startsAt: T1, payUrl: "https://checkout.stripe.test/booking-1" });
    expect(vi.mocked(deps.calendar.book).mock.calls[0][2]).toBe("clarity_remote");
    expect(lines[1].text).toContain("Tuesday, January 5 at 10:00 AM EST");
    expect(lines[1].text).not.toMatch(/booked|all set/i);
  });

  it("the same time again is the same payment, not a second hold", async () => {
    const { deps } = setup({ current: held });
    expect(await holdSession(input, deps)).toMatchObject({ status: "pay", payUrl: "https://checkout.stripe.test/old" });
    expect(deps.store.hold).not.toHaveBeenCalled();
    expect(deps.letGo).not.toHaveBeenCalled();
  });

  it("another time lets the old one go first; one that was just paid stays", async () => {
    const { deps } = setup({ current: held });
    expect(await holdSession({ ...input, start: T2 }, deps)).toMatchObject({ status: "pay" });
    expect(deps.letGo).toHaveBeenCalledWith("old");
    const paid = setup({ current: held });
    paid.deps.letGo.mockResolvedValue(false);
    expect(await holdSession({ ...input, start: T2 }, paid.deps)).toMatchObject({ status: "booked", startsAt: T1 });
    expect(paid.deps.store.hold).not.toHaveBeenCalled();
  });

  it("a bank payment on its way is not called booked, and is not asked for again", async () => {
    const { deps } = setup({ current: held });
    deps.payUrl.mockRejectedValue(new Error("notPayable"));
    deps.letGo.mockResolvedValue(false);
    const out = await holdSession(input, deps);
    expect(out).toMatchObject({ status: "booked", startsAt: T1 });
    expect((out as { reply: string }).reply).toContain("up to 4 business days");
    expect((out as { reply: string }).reply).not.toMatch(/paid and booked/);
    expect(deps.store.hold).not.toHaveBeenCalled();
  });

  it("a paid session is never sold twice", async () => {
    const { deps } = setup({ current: { ...held, paid: true } });
    expect(await holdSession(input, deps)).toMatchObject({ status: "booked", startsAt: T1 });
    expect(deps.payUrl).not.toHaveBeenCalled();
  });

  it("a time that is gone, no calendar, someone else's chat: nothing is held", async () => {
    const gone = setup({ times: { remote: [T2], onsite: [] } });
    expect(await holdSession(input, gone.deps)).toMatchObject({ status: "taken", times: { remote: [T2] } });
    const down = setup({ times: null });
    expect(await holdSession(input, down.deps)).toMatchObject({ status: "unavailable" });
    const other = setup({ session: row({ user_id: "someone-else" }) });
    expect(await holdSession(input, other.deps)).toEqual({ notFound: true });
    for (const s of [gone, down, other]) expect(s.deps.calendar.book).not.toHaveBeenCalled();
  });

  it("no payment page: the time is let go again", async () => {
    const { deps, lines } = setup();
    deps.payUrl.mockRejectedValue(new Error("stripe down"));
    expect(await holdSession(input, deps)).toMatchObject({ status: "unsure" });
    expect(deps.letGo).toHaveBeenCalledWith("booking-1");
    expect(lines[1].text).toContain("nothing was charged");
  });
});

describe("buying a service", () => {
  const input = {
    intakeSessionId: SESSION, offer: "mcc_starter", name: "Ana Diaz", title: "Owner", email: "ana@example.test",
    company: "Diaz Plumbing LLC", entity: "Florida LLC", address: "1 Main St, Tampa, FL 33601", userId: "user-1",
  };
  const bought: Purchase = { quoteId: "q1", proposalNumber: 1001, title: "MioDio Command Center Starter", totalCents: 250000, validUntil: null, url: "https://pay.example.test/o/abc", fresh: true };
  function setup(purchase: Purchase | null = bought, session = row()) {
    const deps = {
      store: { loadSession: vi.fn(async (): Promise<SessionRow | null> => session), saveTurn: vi.fn(async () => {}) },
      purchase: vi.fn<BuyDeps["purchase"]>(async () => purchase), emailLink: vi.fn(async () => {}), scheduleBrief: vi.fn(),
    } satisfies BuyDeps;
    return deps;
  }

  it("gives the page to sign and pay, and emails it once", async () => {
    const deps = setup();
    expect(await buyService(input, deps)).toMatchObject({ status: "sign", url: bought.url });
    expect(deps.purchase.mock.calls[0][4]).toBe(BUY_WORDS.mcc_starter); // our own words, not the chat's
    expect(deps.purchase.mock.calls[0][3]).not.toHaveProperty("userId");
    expect(deps.emailLink).toHaveBeenCalledOnce();
    const again = setup({ ...bought, fresh: false });
    expect(await buyService(input, again)).toMatchObject({ status: "sign", url: bought.url });
    expect(again.emailLink).not.toHaveBeenCalled();
  });

  it("only services with agreed wording, and only in their own chat", async () => {
    const deps = setup();
    expect(await buyService({ ...input, offer: "ai_fibers" }, deps)).toMatchObject({ status: "unavailable" });
    expect(await buyService({ ...input, userId: "someone-else" }, deps)).toEqual({ notFound: true });
    expect(deps.purchase).not.toHaveBeenCalled();
  });

  it("a failed purchase says nothing was charged; a failed email still gives the page", async () => {
    const deps = setup();
    deps.purchase.mockRejectedValueOnce(new Error("db down"));
    expect((await buyService(input, deps) as { reply: string }).reply).toContain("nothing was charged");
    deps.emailLink.mockRejectedValue(new Error("mail down"));
    expect(await buyService(input, deps)).toMatchObject({ status: "sign" });
  });
});

describe("what the site may send", () => {
  const session = { intakeSessionId: SESSION, start: T1, place: "remote", name: "Ana", email: "ana@example.test", timeZone: "America/Chicago", agreed: true, turnstileToken: "t".repeat(20) };
  it("a session needs the ticked terms, and an address only when onsite", () => {
    expect(parseSession(session)).toMatchObject({ place: "remote", address: null });
    expect(parseSession({ ...session, place: "onsite", address: "1 Main St,\nTampa" })).toMatchObject({ address: "1 Main St, Tampa" });
    for (const bad of [{ agreed: false }, { agreed: undefined }, { place: "home" }, { place: "onsite" }, { address: "1 Main St" }, { extra: 1 }]) {
      expect(parseSession({ ...session, ...bad })).toBeNull();
    }
  });
  it("a purchase needs every detail the agreement names, as plain text", () => {
    const buy = { intakeSessionId: SESSION, offer: "mcc_full", name: "Ana", title: "Owner", email: "ana@example.test", company: "Diaz & Sons, LLC", entity: "Florida LLC", address: "1 Main St", turnstileToken: "t".repeat(20) };
    expect(parseBuy(buy)).toMatchObject({ company: "Diaz & Sons, LLC" });
    for (const bad of [{ company: "" }, { entity: undefined }, { address: "x" }, { company: "**Big** Co" }, { title: "[TITLE]" }, { price: 1 }]) {
      expect(parseBuy({ ...buy, ...bad })).toBeNull();
    }
  });
});
