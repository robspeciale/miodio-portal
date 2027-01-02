// The end of the chat (Rob, 2026-12-23): "Your plan", the real open times,
// and booking the free Clarity Call. Everything outside the portal (the AI,
// the calendar, the database) is a stand-in here; the database part is tested
// in tests/db/plan-review.test.ts and the calendar in tests/booking-calendar.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatTurn, type SessionRow, type TranscriptEntry, type TurnChanges } from "@/lib/intake/chat";
import { bookPlanReview, type BookDeps } from "@/lib/intake/book";
import { pickTimes, reviewCalendar, type BookResult } from "@/lib/intake/calendar";
import { readPlanCard } from "@/lib/intake/plan-card";
import { parseBook } from "@/lib/intake/validate";
import type { OfferInfo } from "@/lib/intake/format";
import { CHAT_CLOSING_BOOKED, LAST_AI_MESSAGE } from "@/lib/intake/pace";

const SESSION = "50000000-0000-4000-8000-000000000001";
const T1 = "2027-01-05T15:00:00.000Z"; // a Tuesday, 10:00 AM in New York
const T2 = "2027-01-05T19:00:00.000Z";
const OFFERS = [
  { key: "mcc_full", name: "MioDio Command Center Full", pricing: "listed", priceCents: 500000 },
  { key: "ai_fibers", name: "AI Fibers", pricing: "quoted", priceCents: null },
] as OfferInfo[];
const row = (extra: Partial<SessionRow> = {}): SessionRow => ({
  id: SESSION, user_id: "user-1", org_id: null, chat_mode: "ai", ai_conversation_id: null, transcript: [], has_budget: false, review_starts_at: null, contact_left: false, ...extra,
});

describe('"Your plan"', () => {
  it("only a service with a listed price shows one, and the AI can't put an amount on it", () => {
    expect(readPlanCard({
      items: [
        { offer: "ai_fibers", does: ["Answers the calls you miss", "Costs only $900", 7] },
        { offer: "mcc_full", does: ["Runs your follow-ups"] },
        { offer: "made_up", does: ["Anything"] },
      ],
      verify: ["Which calendar you use"],
    }, OFFERS)).toEqual({
      items: [
        { offer: "ai_fibers", name: "AI Fibers", does: ["Answers the calls you miss"] },
        { offer: "mcc_full", name: "MioDio Command Center Full", does: ["Runs your follow-ups"], listedPriceCents: 500000 },
      ],
      verify: ["Which calendar you use"],
    });
  });

  it("nothing usable is no plan at all", () => {
    for (const v of [null, "x", {}, { items: [] }, { items: [{ offer: "ai_fibers", does: [] }] }]) {
      expect(readPlanCard(v, OFFERS)).toBeNull();
    }
  });
});

describe("a chat turn with the plan", () => {
  const PLAN = { items: [{ offer: "ai_fibers", does: ["Answers the calls you miss"] }], verify: [] };
  const run = async (session: SessionRow, data: object) => {
    const saved: TurnChanges[] = [];
    const messages: string[] = [];
    const result = await chatTurn({
      intakeSessionId: SESSION, message: "Love it", answers: null, budget: null, recommendations: null, referralCode: null,
      trafficSource: null, turnstileToken: "t", userId: "user-1",
    }, {
      store: {
        loadSession: async () => session, startSession: async () => SESSION, saveConsent: async () => {}, saveTurn: async (_s, _u, c) => { saved.push(c); },
        savePlan: async () => "plan-1", planId: async () => null, loadOffers: async () => OFFERS,
        loadPrompt: async () => ({ version: 7, body: "RULES" }), audit: async () => {},
      },
      runAi: async (input) => {
        messages.push(...input.messages.map((m) => String(m.content)));
        return { text: "Your plan is below.\n```json\n" + JSON.stringify(data) + "\n```" } as never;
      },
      scheduleBrief: vi.fn(), openTimes: async () => [T1],
    });
    return { result, saved, messages: messages.join("\n") };
  };

  it("comes with the open times, and both are kept on the chat line", async () => {
    const { result, saved } = await run(row(), { plan: PLAN });
    const card = { items: [{ offer: "ai_fibers", name: "AI Fibers", does: ["Answers the calls you miss"] }], verify: [] };
    expect(result).toMatchObject({ plan: card, offerBooking: true, bookingTimes: [T1] });
    expect(saved[0].entries[1]).toMatchObject({ role: "assistant", plan: card, offerBooking: true });
  });

  it("the AI is told what the plan on screen says", async () => {
    const transcript: TranscriptEntry[] = [
      { role: "user", text: "yes", at: "t" },
      { role: "assistant", text: "Below.", at: "t", plan: readPlanCard(PLAN, OFFERS)! },
    ];
    const { messages } = await run(row({ transcript }), {});
    expect(messages).toContain("AI Fibers: Answers the calls you miss");
  });

  it("once a review is booked, no times are offered again, not even by the fixed closing line", async () => {
    const booked = await run(row({ review_starts_at: T1 }), { offerBooking: true });
    expect(booked.result).not.toHaveProperty("offerBooking");
    const transcript = Array.from({ length: LAST_AI_MESSAGE }, (): TranscriptEntry => ({ role: "user", text: "hi", at: "t" }));
    const over = await run(row({ review_starts_at: T1, transcript }), {});
    expect(over.result).toMatchObject({ reply: CHAT_CLOSING_BOOKED });
    expect(over.result).not.toHaveProperty("offerBooking");
  });
});

describe("the chat's door to the calendar", () => {
  const review = { start: T1, name: "Ana Diaz", email: "ana@example.test", timeZone: "America/Chicago" };
  const booking = { uid: "a".repeat(32), eventTypeId: "portal" as const, starts: T1, ends: "2027-01-05T15:20:00.000Z", hostEmail: "h@example.test", hostName: "Host" };
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("keeps the open times for a minute, and looks again after a booking", async () => {
    let time = 1_000_000;
    const all = (times: string[]) => ({ plan_review: times, clarity_remote: [T2], clarity_onsite: [] });
    const openFor = vi.fn(async () => all([T1, T2]) as ReturnType<typeof all> | null);
    const calendar = reviewCalendar({ openFor: openFor as never, book: async () => ({ ok: false }) }, () => time);
    await calendar.openTimes();
    expect(await calendar.openTimes()).toEqual([T1, T2]);
    expect(await calendar.sessionTimes()).toEqual({ remote: [T2], onsite: [] });
    expect(openFor).toHaveBeenCalledTimes(1);
    time += 61_000;
    await calendar.openTimes();
    expect(openFor).toHaveBeenCalledTimes(2);
    expect(await calendar.book(review, async () => 1)).toEqual({ ok: false, reason: "refused" });
    openFor.mockResolvedValue(null);
    expect(await calendar.openTimes()).toBeNull(); // looked again, and "not available" is never kept
    openFor.mockRejectedValue(new Error("db down"));
    expect(await calendar.openTimes()).toBeNull();
  });

  it("never calls it booked when something broke on the way", async () => {
    const book = async <T,>(_start: string, _guest: unknown, save: (b: typeof booking) => Promise<T>) => ({ ok: true as const, call: booking, saved: await save(booking) });
    const calendar = reviewCalendar({ openFor: (async () => null) as never, book });
    expect(await calendar.book(review, async () => "saved")).toEqual({ ok: true, booking, saved: "saved" });
    expect(await calendar.book(review, async () => { throw new Error("db down"); })).toEqual({ ok: false, reason: "unsure" });
  });

  it("shows up to three times a day, spread out, over six days", () => {
    const day = (d: number) => [14, 15, 16, 17, 18].map((h) => `2027-01-${String(d).padStart(2, "0")}T${h}:00:00.000Z`);
    const picked = pickTimes([4, 5, 6, 7, 8, 11, 12].flatMap(day));
    expect(picked.slice(0, 3)).toEqual(["2027-01-04T14:00:00.000Z", "2027-01-04T16:00:00.000Z", "2027-01-04T18:00:00.000Z"]);
    expect(picked).toHaveLength(18);
    expect(pickTimes([T1])).toEqual([T1]);
    expect(pickTimes([])).toEqual([]);
  });
});

describe("booking the Clarity Call", () => {
  const input = { intakeSessionId: SESSION, start: T1, name: "Ana Diaz", email: "ana@example.test", timeZone: "America/New_York", userId: "user-1" };
  const booking = { uid: "a".repeat(32), eventTypeId: "portal" as const, starts: T1, ends: "2027-01-05T15:20:00.000Z", hostEmail: "h@example.test", hostName: "Host" };
  type No = Extract<BookResult, { ok: false }>;

  function setup({ session = row(), open = [T1, T2] as string[] | null, result = null as No | null } = {}) {
    const lines: TranscriptEntry[] = [];
    // Books by saving, like the real one; `result` is a "no" instead.
    const book: BookDeps["calendar"]["book"] = async (_review, save) => result ?? { ok: true, booking, saved: await save(booking) };
    const deps = {
      store: {
        loadSession: vi.fn(async (): Promise<SessionRow | null> => session),
        saveTurn: vi.fn(async (_s: string, _u: string, c: TurnChanges) => { lines.push(...c.entries); }),
        claimReview: vi.fn(async () => true), releaseReview: vi.fn(async () => {}),
        saveReview: vi.fn(async () => {}),
      },
      calendar: { openTimes: vi.fn(async () => open), book: vi.fn(book) as typeof book },
      scheduleBrief: vi.fn(),
    } satisfies BookDeps;
    return { deps, lines };
  }

  it("books it, saves it and says so in the visitor's own time zone", async () => {
    const { deps, lines } = setup({ session: row({ org_id: "org-1", ai_conversation_id: "talk-1" }) });
    const out = await bookPlanReview({ ...input, timeZone: "America/Chicago" }, deps);
    expect(out).toMatchObject({ status: "booked", startsAt: T1 });
    expect(lines[0]).toMatchObject({ role: "user", text: "Tuesday, January 5 at 9:00 AM CST works for me." });
    expect(lines[1].text).toMatch(/^You're all set, Ana! Your free Clarity Call is booked for Tuesday, January 5 at 9:00 AM CST\. The invitation is on its way to ana@example\.test\./);
    expect(deps.store.saveReview).toHaveBeenCalledOnce();
    expect(deps.scheduleBrief).toHaveBeenCalledWith(SESSION);
  });

  it("someone who never chatted hears about a call, not about a plan, and no brief is written", async () => {
    const { deps, lines } = setup();
    expect(await bookPlanReview(input, deps)).toMatchObject({ status: "booked", startsAt: T1 });
    expect(lines[0].text).toMatch(/^I'd like a free call on /);
    expect(lines[1].text).toContain("Your free call is booked for");
    expect(lines[1].text).not.toMatch(/plan/);
    expect(deps.scheduleBrief).not.toHaveBeenCalled();
  });

  it("someone else's chat is not found, and nothing is booked", async () => {
    const { deps } = setup({ session: row({ user_id: "someone-else" }) });
    expect(await bookPlanReview(input, deps)).toEqual({ notFound: true });
    expect(deps.calendar.book).not.toHaveBeenCalled();
  });

  it("a second booking in the same chat repeats the first", async () => {
    const { deps } = setup({ session: row({ review_starts_at: T2 }) });
    expect(await bookPlanReview(input, deps)).toMatchObject({ status: "booked", startsAt: T2 });
    expect(deps.calendar.book).not.toHaveBeenCalled();
  });

  it("two tabs at once: only one reaches the calendar", async () => {
    const { deps } = setup();
    deps.store.claimReview.mockResolvedValue(false);
    expect(await bookPlanReview(input, deps)).toMatchObject({ status: "unsure" }); // the other is still under way
    deps.store.loadSession.mockResolvedValueOnce(row()).mockResolvedValueOnce(row({ review_starts_at: T2 }));
    expect(await bookPlanReview(input, deps)).toMatchObject({ status: "booked", startsAt: T2 }); // the other is done
    expect(deps.calendar.book).not.toHaveBeenCalled();
  });

  it("a clear no lets them try again at once; no clear answer does not", async () => {
    const no = setup({ result: { ok: false, reason: "refused" } });
    await bookPlanReview(input, no.deps);
    expect(no.deps.store.releaseReview).toHaveBeenCalledOnce();
    const unsure = setup({ result: { ok: false, reason: "unsure" } });
    await bookPlanReview(input, unsure.deps);
    expect(unsure.deps.store.releaseReview).not.toHaveBeenCalled();
  });

  it("a time that is gone is never booked: the visitor gets the times that are left", async () => {
    const early = setup({ open: [T2] });
    expect(await bookPlanReview(input, early.deps)).toMatchObject({ status: "taken", bookingTimes: [T2] });
    expect(early.deps.calendar.book).not.toHaveBeenCalled();
    // Taken in the second between looking and booking.
    const late = setup({ result: { ok: false, reason: "refused" } });
    late.deps.calendar.openTimes.mockResolvedValueOnce([T1, T2]).mockResolvedValueOnce([T2]);
    expect(await bookPlanReview(input, late.deps)).toMatchObject({ status: "taken", bookingTimes: [T2] });
  });

  it("no clear answer from the calendar is never called booked", async () => {
    for (const [open, result, status] of [
      [null, null, "unavailable"], [[T1], { ok: false, reason: "unsure" }, "unsure"], [[T1], { ok: false, reason: "refused" }, "unsure"],
    ] as [string[] | null, No | null, string][]) {
      const { deps, lines } = setup({ open, result });
      const out = await bookPlanReview(input, deps);
      expect(out).toMatchObject({ status });
      expect(lines[1].text).not.toMatch(/all set/);
      expect(deps.store.saveReview).not.toHaveBeenCalled();
    }
  });

  it("booked, but the chat line failed: the visitor still hears it is booked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = setup();
    deps.store.saveTurn.mockRejectedValue(new Error("db down"));
    expect(await bookPlanReview(input, deps)).toMatchObject({ status: "booked" });
  });
});

describe("what the site may send to book", () => {
  const good = { intakeSessionId: SESSION, start: T1, name: "  Ana   Diaz ", email: "ana@example.test", timeZone: "America/Chicago", turnstileToken: "token" };
  it("takes a complete request and tidies the name", () => {
    expect(parseBook(good)).toMatchObject({ name: "Ana Diaz", start: T1, timeZone: "America/Chicago" });
  });
  it("without a chat it may say where the visitor came from; with one it may not", () => {
    const { intakeSessionId, ...noChat } = good;
    const origin = { referralCode: "ana-7", trafficSource: { utm_source: "google" } };
    expect(parseBook(noChat)).toMatchObject({ intakeSessionId: null, referralCode: null, trafficSource: null });
    expect(parseBook({ ...noChat, ...origin })).toMatchObject(origin);
    expect(parseBook({ ...noChat, ...origin, intakeSessionId })).toBeNull();
    expect(parseBook({ ...noChat, intakeSessionId: "not-an-id" })).toBeNull();
    expect(parseBook({ ...noChat, referralCode: "<b>" })).toBeNull();
  });
  it("refuses anything missing, extra or malformed", () => {
    for (const bad of [
      { ...good, name: " " }, { ...good, email: "ana" }, { ...good, start: "tomorrow" }, { ...good, start: "2027-13-45T15:00:00Z" },
      { ...good, timeZone: "Mars/Base" }, { ...good, turnstileToken: undefined }, { ...good, price: 1 }, null,
    ]) expect(parseBook(bad)).toBeNull();
  });
});
