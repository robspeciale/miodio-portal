// Unit tests for the AI Intake Chat and the session-host brief, with every
// outside service replaced by a pretend one (no network, no database):
//   * the strict request check and the answer format (unknown offers
//     dropped, budget in cents, quoted offers never carry a price);
//   * one chat turn: ownership, paused -> scripted, the price guard's one
//     retry then the fixed line plus an audit entry, what is saved;
//   * the brief: AI version with model and prompt version, the template when
//     paused, the template plus an audit entry after two bad prices;
//   * the route's protections: CORS, Turnstile, rate limit, sign-in, ownership.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const fakes = vi.hoisted(() => ({
  verifyTurnstile: vi.fn(async () => true),
  rateOk: { value: true },
  getUser: vi.fn(async (token: string) =>
    token === "a-valid-anonymous-token-123"
      ? { data: { user: { id: "user-1" } }, error: null }
      : { data: { user: null }, error: { message: "bad" } }),
  chatTurn: vi.fn(),
}));
vi.mock("../src/lib/capture/turnstile", () => ({ verifyTurnstile: fakes.verifyTurnstile }));
vi.mock("../src/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: fakes.rateOk.value, error: null }),
    auth: { getUser: fakes.getUser },
  }),
}));
vi.mock("../src/lib/intake/store", () => ({ realChatDeps: () => ({}) }));

import { CHAT_PRICE_FALLBACK } from "../src/lib/intake/pace";
import type { RunAiJobInput, RunAiJobResult } from "../src/lib/ai/run";
import { chatInstructions, cleanReasons, readBudget, readChatData, splitAnswer, type OfferInfo } from "../src/lib/intake/format";
import { parseChat } from "../src/lib/intake/validate";
import { chatTurn, type IntakeStore, type SessionRow, type TurnChanges } from "../src/lib/intake/chat";
import { CHAT_CLOSING, EXPLORE_UNTIL, LAST_AI_MESSAGE, RECOMMEND_FROM, WRAP_UP_FROM, paceNote } from "../src/lib/intake/pace";
import { TEMPLATE, writeBrief, type Brief, type BriefSession, type BriefStore } from "../src/lib/intake/brief";
import { intakeAlertPlan } from "../src/lib/intake/alerts";
import { corsHeaders } from "../src/lib/capture/cors";

const SESSION = "40000000-0000-4000-8000-000000000001";
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

const OFFERS: OfferInfo[] = [
  { key: "mcc_starter", name: "MioDio Command Center Starter", description: "DIY", pricing: "listed", priceCents: 250000, allowedCents: [250000, 250000] },
  { key: "mcc_full", name: "MioDio Command Center Full", description: null, pricing: "listed", priceCents: 500000, allowedCents: [500000] },
  { key: "ai_fibers", name: "AI Fibers", description: "Built for you", pricing: "quoted", priceCents: null, allowedCents: [] },
  { key: "custom_software", name: "Custom Software", description: null, pricing: "quoted", priceCents: null, allowedCents: [] },
];

// An AI answer: the reply, then the JSON block.
const answer = (reply: string, data: unknown) => `${reply}\n\n\`\`\`json\n${JSON.stringify(data)}\n\`\`\``;
const ok = (text: string, conversationId = "conv-1"): RunAiJobResult => ({
  ok: true, text, conversationId, modelId: "m1", modelName: "Gemini 4 Neon", isBackup: false, isSaver: false,
  tokens: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, costMicroUsd: 1, firstReplyMs: 10,
});

describe("request check", () => {
  const good = { message: "We drown in invoices", turnstileToken: TOKEN };
  it("accepts a first message and a follow-up; refuses odd shapes", () => {
    expect(parseChat({ ...good, referralCode: "ana-7", trafficSource: { utm_source: "google" } })).toMatchObject({ intakeSessionId: null, referralCode: "ana-7" });
    expect(parseChat({ ...good, intakeSessionId: SESSION.toUpperCase() })?.intakeSessionId).toBe(SESSION);
    expect(parseChat({ ...good, budget: { lowCents: 300000, highCents: null } })?.budget).toEqual({ lowCents: 300000, highCents: null });
    expect(parseChat({ ...good, consent: "2027-01-02-es" })?.consent).toBe("2027-01-02-es");
    expect(parseChat(good)?.consent).toBeNull();
    for (const bad of [
      {}, { ...good, message: "" }, { ...good, message: "x".repeat(2001) }, { ...good, turnstileToken: "" },
      { ...good, intakeSessionId: "nope" }, { ...good, userId: SESSION }, { ...good, budget: { lowCents: 5, highCents: 1 } },
      { ...good, answers: { "bad key": 1 } }, { ...good, recommendations: [{ offer: "AI!", reason: "x" }] },
      { ...good, intakeSessionId: SESSION, referralCode: "late" }, { ...good, consent: "yes" }, { ...good, consent: true }, [good], null,
    ]) {
      expect(parseChat(bad)).toBeNull();
    }
  });
});

describe("answer format", () => {
  it("instructions: fit rules first, then the catalog (prices only for listed offers), then the format", () => {
    const text = chatInstructions("RULES", OFFERS);
    expect(text.startsWith("RULES")).toBe(true);
    expect(text).toContain("mcc_starter: MioDio Command Center Starter. DIY Listed price: $2,500.");
    expect(text).toMatch(/ai_fibers: AI Fibers\. Built for you Quoted by the team/);
    expect(text.indexOf("OFFER CATALOG")).toBeLessThan(text.indexOf("ANSWER FORMAT"));
    // The same input gives the same text, so providers can cache it.
    expect(chatInstructions("RULES", OFFERS)).toBe(text);
  });

  it("splits the reply from the JSON block; a broken block gives no data", () => {
    expect(splitAnswer(answer("Hi there.", { askBudget: true }))).toEqual({ reply: "Hi there.", json: { askBudget: true } });
    expect(splitAnswer("Just text")).toEqual({ reply: "Just text", json: null });
    expect(splitAnswer("Text\n```json\n{oops\n```").json).toBeNull();
    // The model's notes to itself (real wording, 2026-12-31) never reach the visitor.
    const notes = "Since they're open to something new, MioDio Command Center Full fits them best.\n\nLet's keep the recommendation clean, crisp, and under 75 words, then close by asking if it sounds right.";
    expect(splitAnswer(answer(`${notes}\n\nI'd go with MioDio Command Center Full.\n\nDoes that sound right?`, {})).reply).toBe("I'd go with MioDio Command Center Full.\n\nDoes that sound right?");
    expect(splitAnswer(answer(notes, {})).reply).toBe(""); // only notes: the chat asks again
    const real = "AI Fibers can draft each customer reply in your tone, under 50 words.\n\nDoes that sound like the help you need?";
    expect(splitAnswer(real).reply).toBe(real); // about the visitor's own replies, so it stays
    expect(splitAnswer("Let's keep Copilot, then.\n\nThe bots can write posts under 50 words.").reply).toBe("Let's keep Copilot, then.\n\nThe bots can write posts under 50 words.");
    // A reply cut off inside its data block: the raw JSON is never shown.
    expect(splitAnswer('Sounds good. ```json {"recommendations": [{"offer": "mcc_full", "reason": "Fits if')).toEqual({ reply: "Sounds good.", json: null });
  });

  it("keeps only active offer keys, once each, at most 4; reads the budget as cents", () => {
    const data = readChatData({
      recommendations: [{ offer: "ai_fibers", reason: " Built  for you " }, { offer: "made_up", reason: "x" },
        { offer: "ai_fibers", reason: "again" }, { offer: "retired_offer", reason: "old key" }, "junk"],
      alternatives: [{ offer: "custom_software" }],
      budget: { low: 3000, high: 6000 }, askBudget: "yes", offerBooking: true,
    }, OFFERS);
    expect(data).toEqual({
      recommendations: [{ offer: "ai_fibers", reason: "Built for you" }],
      alternatives: [{ offer: "custom_software", reason: "" }],
      budget: { lowCents: 300000, highCents: 600000 }, askBudget: false, offerBooking: true, plan: null, order: null, soFar: undefined,
    });
    expect(readBudget({ low: 5000, high: null })).toEqual({ lowCents: 500000, highCents: null });
    expect(readBudget({ low: 5000, high: 100 })).toBeNull();
    expect(readBudget({ low: -1 })).toBeNull();
    expect(readBudget({ low: "5000" })).toBeNull();
  });

  it("a quoted offer's reason never carries any amount; a listed one only its listed price", () => {
    expect(cleanReasons([
      { offer: "ai_fibers", reason: "About $2,500 each" },
      { offer: "custom_software", reason: "Fits your $2,500 budget" },
      { offer: "mcc_starter", reason: "Only $2,500" },
      { offer: "mcc_full", reason: "Just $999" },
    ], OFFERS, "my budget is $2,500")).toEqual([
      { offer: "ai_fibers", reason: "" },
      { offer: "custom_software", reason: "" },
      { offer: "mcc_starter", reason: "Only $2,500" },
      { offer: "mcc_full", reason: "" },
    ]);
  });
});

// The open times the pretend calendar has.
const TIMES = ["2027-01-05T15:00:00.000Z", "2027-01-05T19:00:00.000Z"];
const openTimes = async () => TIMES;

// A pretend store that remembers what was saved.
function makeStore(session: Partial<SessionRow> | null = {}) {
  const saved: TurnChanges[] = [];
  const plans: unknown[] = [];
  const audits: { action: string; details: Record<string, unknown> }[] = [];
  const consents: (string | null | undefined)[] = []; // what was saved on a new chat or an old one
  const store: IntakeStore = {
    loadSession: async (id) => (session === null || id !== SESSION ? null : {
      id: SESSION, user_id: "user-1", org_id: null, chat_mode: "ai", ai_conversation_id: null, transcript: [], has_budget: false, review_starts_at: null, contact_left: false, ...session,
    }),
    startSession: async (_u, _r, _t, consent) => { consents.push(consent); return SESSION; },
    saveConsent: async (_s, _u, version) => { consents.push(version); },
    saveTurn: async (_s, _u, changes) => { saved.push(changes); },
    savePlan: async (_s, recs, alts) => { plans.push({ recs, alts }); return "plan-1"; },
    planId: async () => null,
    loadOffers: async () => OFFERS,
    loadPrompt: async () => ({ version: 1, body: "FIT RULES" }),
    audit: async (action, _o, _t, _s, details) => { audits.push({ action, details }); },
  };
  return { store, saved, plans, audits, consents };
}
const turn = (message: string, extra: Partial<Parameters<typeof chatTurn>[0]> = {}) => ({
  intakeSessionId: SESSION, message, answers: null, budget: null, recommendations: null, referralCode: null,
  trafficSource: null, turnstileToken: TOKEN, userId: "user-1", ...extra,
});

describe("one chat turn", () => {
  let calls: RunAiJobInput[];
  const runAiWith = (...results: RunAiJobResult[]) => vi.fn(async (input: RunAiJobInput) => {
    calls.push(input);
    return results.shift() ?? { paused: true as const, reason: "unavailable" as const };
  });
  beforeEach(() => { calls = []; });

  it("the consent is saved before anything goes to the AI, once per chat", async () => {
    const order: string[] = [];
    const turnWith = async (session: Partial<SessionRow> | null, extra: Parameters<typeof turn>[1]) => {
      const s = makeStore(session);
      const runAi = vi.fn(async () => { order.push(s.consents.length ? "AI after consent" : "AI first"); return { paused: true as const, reason: "unavailable" as const }; });
      await chatTurn(turn("We drown in invoices", extra), { store: s.store, runAi, scheduleBrief: vi.fn(), openTimes });
      return s.consents;
    };
    expect(await turnWith(null, { intakeSessionId: null, consent: "2027-01-02-es" })).toEqual(["2027-01-02-es"]);
    expect(await turnWith({}, { consent: "2027-01-02-en" })).toEqual(["2027-01-02-en"]);
    expect(order).toEqual(["AI after consent", "AI after consent"]);
    expect(await turnWith({ consented: true }, { consent: "2027-01-02-en" })).toEqual([]);
  });

  it("someone else's chat is 'not found'; nothing is asked or saved", async () => {
    const { store, saved } = makeStore({ user_id: "someone-else" });
    const runAi = runAiWith();
    expect(await chatTurn(turn("hi"), { store, runAi, scheduleBrief: vi.fn(), openTimes })).toEqual({ notFound: true });
    expect(runAi).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("answers with the reply, the plan (prices only on listed offers) and the flags; saves the turn", async () => {
    const { store, saved, plans } = makeStore();
    const runAi = runAiWith(ok(answer("AI Fibers fit, and MioDio Command Center Starter is $2,500.", {
      recommendations: [{ offer: "ai_fibers", reason: "You want it built for you" }, { offer: "nope", reason: "x" }],
      alternatives: [{ offer: "mcc_starter", reason: "If you want to run it yourself" }],
      askBudget: true, offerBooking: true,
    })));
    const result = await chatTurn(turn("We drown in invoices"), { store, runAi, scheduleBrief: vi.fn(), openTimes });
    expect(result).toEqual({
      mode: "ai", intakeSessionId: SESSION, livePlanId: "plan-1",
      reply: "AI Fibers fit, and MioDio Command Center Starter is $2,500.",
      recommendations: [{ offer: "ai_fibers", name: "AI Fibers", reason: "You want it built for you" }],
      alternatives: [{ offer: "mcc_starter", name: "MioDio Command Center Starter", reason: "If you want to run it yourself", listedPriceCents: 250000 }],
      askBudget: true, offerBooking: true, bookingTimes: TIMES,
    });
    // The fixed instructions lead; the transcript follows.
    expect(calls[0]).toMatchObject({ job: "intake_chat", intakeSessionId: SESSION, messages: [{ role: "user", content: "We drown in invoices" }, { role: "user", content: expect.stringContaining(paceNote(1)!) }] });
    // Nothing can be paid for here, so the AI must not send them to a paid session.
    expect(calls[0].messages.at(-1)?.content).toContain("nothing can be paid for or booked online here except the free Clarity Call");
    expect(calls[0].instructions.startsWith("FIT RULES")).toBe(true);
    // The visitor is watching: a silent model must give way to the backup soon.
    expect(calls[0].someoneWaits).toBe(true);
    expect(saved[0].entries.map((e) => e.role)).toEqual(["user", "assistant"]);
    expect(saved[0].conversation).toBe("conv-1");
    expect(plans).toEqual([{ recs: [{ offer: "ai_fibers", reason: "You want it built for you" }],
      alts: [{ offer: "mcc_starter", reason: "If you want to run it yourself" }] }]);
  });

  it("continues the chat's conversation and saves the budget in cents; never asks for it twice", async () => {
    const { store, saved } = makeStore({ ai_conversation_id: "conv-9", has_budget: true });
    const runAi = runAiWith(ok(answer("Thanks!", { budget: { low: 3000, high: 6000 }, askBudget: true }), "conv-9"));
    const result = await chatTurn(turn("Between $3,000 and $6,000"), { store, runAi, scheduleBrief: vi.fn(), openTimes });
    expect(calls[0].conversationId).toBe("conv-9");
    expect(result).not.toHaveProperty("askBudget");
    expect(saved[0].budget).toEqual({ low_cents: 300000, high_cents: 600000 });
  });

  it.each(["cap", "conversation_limit", "unavailable"] as const)("paused (%s): the site runs its script, never an error", async (reason) => {
    const { store, saved } = makeStore();
    const runAi = runAiWith({ paused: true, reason });
    expect(await chatTurn(turn("hello"), { store, runAi, scheduleBrief: vi.fn(), openTimes }))
      .toEqual({ mode: "scripted", intakeSessionId: SESSION, livePlanId: null });
    expect(saved).toEqual([{ entries: [expect.objectContaining({ role: "user", text: "hello" })], mode: "scripted" }]);
  });

  it("a chat already scripted asks no AI; saves the script's answers and cards (unknown offers dropped)", async () => {
    const { store, saved, plans } = makeStore({ chat_mode: "scripted" });
    const runAi = runAiWith();
    const result = await chatTurn(turn("Build it for me", {
      answers: { buildOrRun: "built" }, recommendations: [{ offer: "ai_fibers", reason: "Built for you" }, { offer: "nope", reason: "" }],
    }), { store, runAi, scheduleBrief: vi.fn(), openTimes });
    expect(result).toEqual({ mode: "scripted", intakeSessionId: SESSION, livePlanId: "plan-1" });
    expect(runAi).not.toHaveBeenCalled();
    expect(saved[0]).toMatchObject({ answers: { buildOrRun: "built" }, mode: "scripted" });
    expect(plans).toEqual([{ recs: [{ offer: "ai_fibers", reason: "Built for you" }], alts: [] }]);
  });

  it("an invented price is asked for once more; a clean second answer is used", async () => {
    const { store, audits } = makeStore();
    const runAi = runAiWith(ok(answer("AI Fibers start at $1,800.", {})), ok(answer("The team quotes AI Fibers after a Strategy Session.", {})));
    const result = await chatTurn(turn("How much are AI Fibers?"), { store, runAi, scheduleBrief: vi.fn(), openTimes });
    expect(result).toMatchObject({ mode: "ai", reply: "The team quotes AI Fibers after a Strategy Session." });
    expect(calls).toHaveLength(2);
    expect(calls[1].conversationId).toBe("conv-1");
    expect(calls[1].messages.at(-1)?.content).toMatch(/Note from the MioDio portal/);
    expect(audits).toEqual([]);
  });

  it("an invented price twice: the fixed line is shown and the event is audited", async () => {
    const { store, saved, audits } = makeStore();
    const runAi = runAiWith(ok(answer("About $1,800.", {})), ok(answer("Roughly $2k.", {
      recommendations: [{ offer: "custom_software", reason: "Usually $20,000" }],
    })));
    const result = await chatTurn(turn("Price?"), { store, runAi, scheduleBrief: vi.fn(), openTimes });
    expect(result).toMatchObject({ reply: CHAT_PRICE_FALLBACK, recommendations: [{ offer: "custom_software", reason: "" }] });
    expect(saved[0].entries[1].text).toBe(CHAT_PRICE_FALLBACK);
    // The next step is the free review, never the paid session.
    expect(CHAT_PRICE_FALLBACK).toMatch(/free Clarity Call/);
    expect(CHAT_PRICE_FALLBACK).not.toMatch(/Strategy Session/);
    expect(audits).toEqual([{ action: "ai.price_fallback", details: { job: "intake_chat", amounts: 2 } }]);
  });

  it("a figure the visitor typed may be repeated", async () => {
    const { store } = makeStore();
    const runAi = runAiWith(ok(answer("A $4,000 budget works well for AI Fibers.", {})));
    expect(await chatTurn(turn("My budget is $4,000"), { store, runAi, scheduleBrief: vi.fn(), openTimes }))
      .toMatchObject({ reply: "A $4,000 budget works well for AI Fibers." });
    expect(calls).toHaveLength(1);
  });

  it("may add up what the problem costs from the visitor's own two numbers, in one go", async () => {
    const { store } = makeStore({ transcript: [{ role: "user", text: "About ten calls a week ring out", at: "t" }, { role: "assistant", text: "Ouch! What is a job worth?", at: "t" }] });
    const runAi = runAiWith(ok(answer("So that's up to $4,500 a week.", {})));
    expect(await chatTurn(turn("around $450"), { store, runAi, scheduleBrief: vi.fn(), openTimes }))
      .toMatchObject({ reply: "So that's up to $4,500 a week." });
    expect(calls).toHaveLength(1);
  });

  it("reminds it of the questions it already asked, so none is asked twice", async () => {
    const { store } = makeStore({ transcript: [
      { role: "user", text: "We miss calls", at: "t" },
      { role: "assistant", text: "Oh no! How many ring out in a busy week?", at: "t" },
      { role: "user", text: "ten", at: "t" },
      { role: "assistant", text: "Ouch. Do scheduling or invoices eat your time too?", at: "t" },
    ] });
    await chatTurn(turn("not really"), { store, runAi: runAiWith(ok(answer("Good.", {}))), scheduleBrief: vi.fn(), openTimes });
    const note = calls[0].messages.at(-1)?.content;
    expect(note).toContain('"How many ring out in a busy week?"');
    expect(note).toContain('"Do scheduling or invoices eat your time too?"');
    expect(note).not.toContain("Ouch");
  });

  it("looks everything up at the same time, so the visitor waits for one lookup and not for all of them", async () => {
    const { store } = makeStore();
    let running = 0, most = 0;
    const slow = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...a: A) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return f(...a);
    };
    const busy = { ...store, loadSession: slow(store.loadSession), loadOffers: slow(store.loadOffers), loadPrompt: slow(store.loadPrompt) };
    await chatTurn(turn("hi"), { store: busy, runAi: runAiWith(ok(answer("Hi.", {}))), scheduleBrief: vi.fn(), openTimes: slow(openTimes) });
    expect(most).toBe(4);
  });

  // A chat where the visitor already sent this many messages.
  const past = (visitorMessages: number) => Array.from({ length: visitorMessages }, (_, i) => [
    { role: "user" as const, text: `m${i}`, at: "t" }, { role: "assistant" as const, text: `r${i}`, at: "t" },
  ]).flat();

  it("reminds it not to recommend too soon, and later to recommend and wrap up; a reminder follows the transcript and is never saved", async () => {
    expect([1, EXPLORE_UNTIL].map((n) => /do not say which service fits yet/.test(paceNote(n) ?? ""))).toEqual([true, true]);
    expect(paceNote(EXPLORE_UNTIL)).toContain("If they already said that was all of it, do not ask for more problems");
    expect([EXPLORE_UNTIL + 1, RECOMMEND_FROM - 1].map(paceNote)).toEqual([null, null]);
    expect(paceNote(RECOMMEND_FROM)).toMatch(/not recommended anything yet/);
    expect(paceNote(WRAP_UP_FROM)).toMatch(/bring it to a close/);

    const { store, saved } = makeStore({ transcript: past(RECOMMEND_FROM - 1) });
    await chatTurn(turn("and another thing"), { store, runAi: runAiWith(ok(answer("Sure.", {}))), scheduleBrief: vi.fn(), openTimes });
    expect(calls[0].messages.at(-2)).toEqual({ role: "user", content: "and another thing" });
    expect(calls[0].messages.at(-1)?.content).toContain(paceNote(RECOMMEND_FROM));
    expect(saved[0].entries.map((e) => e.text)).toEqual(["and another thing", "Sure."]);
  });

  it("the last AI message is answered; after it the fixed closing line costs no AI call", async () => {
    const last = makeStore({ transcript: past(LAST_AI_MESSAGE - 1) });
    await chatTurn(turn("still here"), { store: last.store, runAi: runAiWith(ok(answer("Yes.", {}))), scheduleBrief: vi.fn(), openTimes });
    expect(calls).toHaveLength(1);

    const { store, saved } = makeStore({ org_id: "org-1", transcript: past(LAST_AI_MESSAGE) });
    const runAi = runAiWith();
    const scheduleBrief = vi.fn();
    expect(await chatTurn(turn("one more"), { store, runAi, scheduleBrief, openTimes })).toEqual({
      mode: "ai", intakeSessionId: SESSION, livePlanId: null, reply: CHAT_CLOSING, offerBooking: true, bookingTimes: TIMES,
    });
    expect(runAi).not.toHaveBeenCalled();
    expect(scheduleBrief).not.toHaveBeenCalled();
    expect(saved[0].entries.map((e) => e.text)).toEqual(["one more", CHAT_CLOSING]);
  });

  it("a turned-down recommendation is cleared from the plan", async () => {
    const { store, plans } = makeStore();
    const runAi = runAiWith(ok(answer("What part felt off?", { recommendations: [] })));
    expect(await chatTurn(turn("not what I want"), { store, runAi, scheduleBrief: vi.fn(), openTimes })).toMatchObject({ recommendations: [] });
    expect(plans).toEqual([{ recs: [], alts: [] }]);
  });

  it("a chat that belongs to a lead rewrites the brief after the response", async () => {
    const { store } = makeStore({ org_id: "org-1" });
    const scheduleBrief = vi.fn();
    await chatTurn(turn("One more thing"), { store, runAi: runAiWith(ok(answer("Noted.", {}))), scheduleBrief, openTimes });
    expect(scheduleBrief).toHaveBeenCalledWith(SESSION);
    const anon = makeStore();
    const none = vi.fn();
    await chatTurn(turn("hi"), { store: anon.store, runAi: runAiWith(ok(answer("Hi.", {}))), scheduleBrief: none, openTimes });
    expect(none).not.toHaveBeenCalled();
  });
});

describe("the session host's brief", () => {
  const session: BriefSession = {
    id: SESSION, org_id: "org-1", user_id: "user-1", chat_mode: "ai",
    transcript: [{ role: "user", text: "We drown in invoices, budget $4,000", at: "t" }, { role: "assistant", text: "Got it.", at: "t" }],
    answers: { tools: "QuickBooks" }, budget: { lowCents: 300000, highCents: 600000 },
  };
  function briefStore(s: BriefSession | null = session) {
    const briefs: { brief: Brief; model: string; promptVersion: string }[] = [];
    const audits: string[] = [];
    const store: BriefStore = {
      loadSession: async () => s,
      loadPlan: async () => ({ recommendations: [{ offer: "ai_fibers", reason: "Built for you" }], alternatives: [] }),
      loadContact: async () => ({ name: "Ana", email: "ana@example.test", company: "Ana Co" }),
      loadOffers: async () => OFFERS,
      loadPrompt: async () => ({ version: 3, body: "BRIEF RULES" }),
      saveBrief: async (_o, _s, brief, model, promptVersion) => { briefs.push({ brief, model, promptVersion }); return briefs.length; },
      audit: async (action) => { audits.push(action); },
    };
    return { store, briefs, audits };
  }
  const part = (extra: Record<string, unknown> = {}) => answer("", {
    pain_points: ["We drown in invoices"], tools: ["QuickBooks"], questions: ["How many invoices a week?"],
    alternative_ideas: ["A reminder Fiber"], ai_read: "Hands-off owner with a $4,000 budget.", ...extra,
  });

  it("the AI writes it; facts come from the database; model and prompt version are kept; the host is alerted", async () => {
    const { store, briefs } = briefStore();
    const alert = vi.fn();
    const runAi = vi.fn<(input: RunAiJobInput) => Promise<RunAiJobResult>>(async () => ok(part()));
    expect(await writeBrief(SESSION, { store, runAi, alert })).toEqual({ version: 1, source: "ai" });
    expect(runAi.mock.calls[0][0]).toMatchObject({ job: "session_brief", orgId: "org-1" });
    expect(runAi.mock.calls[0][0].instructions.startsWith("BRIEF RULES")).toBe(true);
    // One call is enough: little thinking, and room left for the answer.
    expect(runAi).toHaveBeenCalledTimes(1);
    expect(runAi.mock.calls[0][0].thinkLittle).toBe(true);
    expect(runAi.mock.calls[0][0].maxOutputTokens).toBeGreaterThanOrEqual(4000);
    expect(briefs[0]).toMatchObject({ model: "Gemini 4 Neon", promptVersion: "intake_chat.brief v3" });
    expect(briefs[0].brief).toMatchObject({
      source: "ai", recommended: [{ offer: "ai_fibers", name: "AI Fibers", description: "Built for you", reason: "Built for you" }],
      pain_points: ["We drown in invoices"], budget: { low_cents: 300000, high_cents: 600000 },
      contact: { name: "Ana", email: "ana@example.test", company: "Ana Co" }, ai_read: "Hands-off owner with a $4,000 budget.",
    });
    expect(alert).toHaveBeenCalledWith("org-1");
  });

  it("paused: filled from the template with the visitor's own answers", async () => {
    const { store, briefs } = briefStore();
    const result = await writeBrief(SESSION, { store, runAi: async () => ({ paused: true, reason: "cap" }), alert: vi.fn() });
    expect(result).toEqual({ version: 1, source: "template" });
    expect(briefs[0]).toMatchObject({ model: TEMPLATE, promptVersion: TEMPLATE });
    expect(briefs[0].brief).toMatchObject({
      source: "template", pain_points: ["We drown in invoices, budget $4,000"], tools: ["QuickBooks"], ai_read: null,
      recommended: [{ offer: "ai_fibers" }], contact: { email: "ana@example.test" },
    });
    expect(briefs[0].brief.questions.length).toBeGreaterThan(0);
  });

  it("an invented price twice: the template is used and the event audited", async () => {
    const { store, briefs, audits } = briefStore();
    const runAi = vi.fn(async () => ok(part({ ai_read: "Custom software would run about $30,000." })));
    expect(await writeBrief(SESSION, { store, runAi, alert: vi.fn() })).toEqual({ version: 1, source: "template" });
    expect(runAi).toHaveBeenCalledTimes(2);
    expect(audits).toEqual(["ai.price_fallback"]);
    expect(briefs[0].model).toBe(TEMPLATE);
  });

  it("no lead account yet: no brief", async () => {
    const { store, briefs } = briefStore({ ...session, org_id: null });
    expect(await writeBrief(SESSION, { store, runAi: vi.fn(), alert: vi.fn() })).toBeNull();
    expect(briefs).toEqual([]);
  });

  it("the alert goes to the one person the database names, linking the lead", async () => {
    const db = { rpc: vi.fn(async () => ({ data: "host-1", error: null })) };
    expect(await intakeAlertPlan({ type: "leadBrief", orgId: "org-1" }, db)).toEqual([
      { userId: "host-1", alert: expect.objectContaining({ link: "/team/leads/org-1", kind: "projects" }) },
    ]);
    expect(await intakeAlertPlan({ type: "leadBrief", orgId: "org-1" }, { rpc: async () => ({ data: null, error: null }) })).toEqual([]);
  });
});

describe("POST /api/intake/chat", () => {
  const SITE = "https://miodiollc.com";
  let POST: (r: Request) => Promise<Response>;
  let OPTIONS: (r: Request) => Response;
  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("../src/lib/intake/chat", () => ({ chatTurn: fakes.chatTurn }));
    ({ POST, OPTIONS } = await import("../src/app/api/intake/chat/route"));
    vi.stubEnv("NODE_ENV", "production");
    fakes.verifyTurnstile.mockResolvedValue(true);
    fakes.rateOk.value = true;
    fakes.chatTurn.mockReset();
    fakes.chatTurn.mockResolvedValue({ mode: "ai", intakeSessionId: SESSION, livePlanId: null, reply: "Hi" });
  });
  const send = (body: unknown, headers: Record<string, string> = {}) =>
    POST(new Request("https://app.example.test/api/intake/chat", {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE, authorization: "Bearer a-valid-anonymous-token-123", ...headers },
      body: JSON.stringify(body),
    }));
  const body = { intakeSessionId: SESSION, message: "Hello", turnstileToken: TOKEN };

  it("answers the site with CORS headers, for the signed-in visitor", async () => {
    const res = await send(body);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(await res.json()).toEqual({ ok: true, mode: "ai", intakeSessionId: SESSION, livePlanId: null, reply: "Hi" });
    expect(fakes.chatTurn.mock.calls[0][0]).toMatchObject({ userId: "user-1", message: "Hello" });
  });

  it("the preflight lets the site send its sign-in token", () => {
    const res = OPTIONS(new Request("https://app.example.test/api/intake/chat", { method: "OPTIONS", headers: { origin: SITE } }));
    expect(res.status).toBe(204);
    expect(corsHeaders(SITE, "production")["Access-Control-Allow-Headers"]).toBe("Content-Type, Authorization");
  });

  it("refuses another site, a failed Turnstile check, too many requests, bad input", async () => {
    expect((await send(body, { origin: "https://evil.example" })).status).toBe(403);
    fakes.verifyTurnstile.mockResolvedValueOnce(false);
    expect(await (await send(body)).json()).toEqual({ ok: false, error: "verification_failed" });
    fakes.rateOk.value = false;
    expect((await send(body)).status).toBe(429);
    fakes.rateOk.value = true;
    expect((await send({ ...body, message: "" })).status).toBe(400);
    expect(fakes.chatTurn).not.toHaveBeenCalled();
  });

  it("asks Cloudflare and the sign-in service at the same time, so the visitor waits once", async () => {
    let cloudflareDone = false, askedMeanwhile = false;
    fakes.verifyTurnstile.mockImplementationOnce(async () => { await new Promise((r) => setTimeout(r, 20)); cloudflareDone = true; return true; });
    fakes.getUser.mockImplementationOnce(async () => { askedMeanwhile = !cloudflareDone; return { data: { user: { id: "user-1" } }, error: null }; });
    expect((await send(body)).status).toBe(200);
    expect(askedMeanwhile).toBe(true);
  });

  it("asks nobody outside once this visitor sent too many messages", async () => {
    fakes.verifyTurnstile.mockClear();
    fakes.getUser.mockClear();
    fakes.rateOk.value = false;
    expect((await send(body)).status).toBe(429);
    expect(fakes.verifyTurnstile).not.toHaveBeenCalled();
    expect(fakes.getUser).not.toHaveBeenCalled();
  });

  it("401 without a valid sign-in token; 404 for a chat that is not theirs", async () => {
    expect((await send(body, { authorization: "" })).status).toBe(401);
    expect((await send(body, { authorization: "Bearer a-forged-token-of-some-length" })).status).toBe(401);
    expect(fakes.chatTurn).not.toHaveBeenCalled();
    fakes.chatTurn.mockResolvedValueOnce({ notFound: true });
    expect(await (await send(body)).json()).toEqual({ ok: false, error: "not_found" });
  });

  it("paused: 200 with mode scripted, never an error", async () => {
    fakes.chatTurn.mockResolvedValueOnce({ mode: "scripted", intakeSessionId: SESSION, livePlanId: null });
    const res = await send(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, mode: "scripted", intakeSessionId: SESSION, livePlanId: null });
  });
});
