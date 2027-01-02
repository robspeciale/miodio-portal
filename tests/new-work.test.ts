// Unit tests for new work (the client's AI interview and the AI quote
// draft), with runAiJob and the database replaced by pretend ones (no
// network, no database):
//   * the answer formats: no price in the catalog the AI sees, strict
//     reading of the scope and the quote lines;
//   * one interview turn: ownership, paused -> the form, the price guard's
//     one retry then the fixed line plus an audit entry, what is saved;
//   * the quote draft: paused -> "AI is paused" (nothing drafted), lines
//     without prices, the price guard, the hand-made draft;
//   * who the "new request" alert goes to.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { SAY_YOU_ARE_AI } from "../src/lib/ai/honesty";
import { QUOTED_PRICE_FALLBACK } from "../src/lib/ai/price-guard";
import type { RunAiJobInput, RunAiJobResult } from "../src/lib/ai/run";
import {
  catalogText, cleanLines, interviewPriceCheck, mergeScope, readQuoteDraft, readScope, type OfferInfo,
} from "../src/lib/new-work/format";
import { interviewTurn, type NewWorkStore, type RequestRow, type TurnChanges } from "../src/lib/new-work/interview";
import { draftQuote, draftQuoteByHand, type QuoteDraftInput, type QuoteDraftStore } from "../src/lib/new-work/quote-draft";
import { newWorkAlertPlan } from "../src/lib/new-work/alerts";

const OFFERS: OfferInfo[] = [
  { key: "mcc_starter", name: "MioDio Command Center Starter", description: "DIY", pricing: "listed", allowedCents: [250000] },
  { key: "ai_fibers", name: "AI Fibers", description: "Built for you", pricing: "quoted", allowedCents: [] },
  { key: "custom_software", name: "Custom software", description: null, pricing: "quoted", allowedCents: [] },
];

const answer = (reply: string, data: unknown) => `${reply}\n\n\`\`\`json\n${JSON.stringify(data)}\n\`\`\``;
const ok = (text: string, conversationId = "conv-1"): RunAiJobResult => ({
  ok: true, text, conversationId, modelId: "m1", modelName: "GPT-6.2 Sol", isBackup: false, isSaver: false,
  tokens: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, costMicroUsd: 1, firstReplyMs: 10,
});
const PAUSED: RunAiJobResult = { paused: true, reason: "cap" };

const request = (over: Partial<RequestRow> = {}): RequestRow => ({
  id: "req-1", org_id: "org-a", requested_by: "user-1", status: "interviewing", mode: "ai",
  transcript: [], scope: {}, ai_conversation_id: null, quote_id: null, created_at: "2027-01-02T12:00:00Z", ...over,
});

// A pretend store that records what was saved.
function store(row: RequestRow | null, prompt: string | null = "RULES", agreedAt: string | null = "2027-01-01T12:00:00Z") {
  const saved: TurnChanges[] = [];
  const audits: string[] = [];
  const quotes: { draft: QuoteDraftInput; conversationId: string | null }[] = [];
  const paused: string[] = [];
  const s: NewWorkStore & QuoteDraftStore = {
    loadRequest: async () => row,
    loadOffers: async () => OFFERS,
    loadPrompt: async () => (prompt ? { version: 1, body: prompt } : null),
    saveTurn: async (_id, _user, changes) => { saved.push(changes); },
    audit: async (action) => { audits.push(action); },
    createQuote: async (_id, _staff, draft, conversationId) => { quotes.push({ draft, conversationId }); return "quote-1"; },
    markPaused: async (id) => { paused.push(id); },
    // As in the database: only an agreement from before the request counts.
    agreedToAi: async (_user, by) => agreedAt !== null && agreedAt <= by,
  };
  return { s, saved, audits, quotes, paused };
}

// runAiJob, mocked: answers in order.
const runAi = (...answers: RunAiJobResult[]) => {
  const fn = vi.fn(async (input: RunAiJobInput) => { void input; return answers.shift() ?? PAUSED; });
  return fn;
};

describe("answer formats", () => {
  it("the catalog the AI sees has no prices at all", () => {
    const text = catalogText(OFFERS);
    expect(text).toContain("mcc_starter: MioDio Command Center Starter. DIY");
    expect(text).not.toMatch(/\$|2,500|2500/);
  });

  it("a scope keeps only known parts and catalog offers", () => {
    expect(readScope({ task: " Copy orders ", price: "$9", offer: "made_up", offer_reason: "x", tools: 5 }, OFFERS)).toEqual({ task: "Copy orders" });
    expect(readScope({ offer: "ai_fibers", offer_reason: "Separate task" }, OFFERS)).toEqual({ offer: "ai_fibers", offer_reason: "Separate task" });
    expect(mergeScope({ task: "A", tools: "Gmail" }, { task: "B" })).toEqual({ task: "B", tools: "Gmail" });
  });

  it("the interview never lets a catalog price through, only what the client typed", () => {
    expect(interviewPriceCheck("That costs $2,500.", {}, "").ok).toBe(false);
    expect(interviewPriceCheck("Your budget of $3,000 noted.", {}, "my budget is $3,000").ok).toBe(true);
    expect(interviewPriceCheck("Fine", { summary: "about $9k" }, "").ok).toBe(false);
  });

  it("quote lines: catalog offers only, no price fields, amounts stripped from quoted lines", () => {
    const draft = readQuoteDraft({
      title: "Orders", scope: "Copy orders",
      items: [{ offer: "ai_fibers", description: "Order copier for $4,000", quantity: 2, unit_price_cents: 400000 },
        { offer: "made_up" }, { offer: "mcc_starter", description: "Setup at $2,500", quantity: 0.5 }],
    }, OFFERS);
    expect(draft.items).toEqual([
      { offer: "ai_fibers", description: "Order copier for $4,000", quantity: 2 },
      { offer: "mcc_starter", description: "Setup at $2,500", quantity: 1 },
    ]);
    expect(cleanLines(draft.items, OFFERS, "")).toEqual([
      { offer: "ai_fibers", description: "", quantity: 2 },
      { offer: "mcc_starter", description: "Setup at $2,500", quantity: 1 }, // a listed price may stay on a listed line
    ]);
  });
});

describe("interview turn", () => {
  const input = { requestId: "req-1", userId: "user-1", message: "We copy 40 orders a day by hand" };

  it("only the request's own client, while still answering", async () => {
    const ai = runAi();
    expect(await interviewTurn({ ...input, userId: "user-2" }, { store: store(request()).s, runAi: ai })).toEqual({ notFound: true });
    expect(await interviewTurn(input, { store: store(request({ status: "submitted" })).s, runAi: ai })).toEqual({ notFound: true });
    expect(await interviewTurn(input, { store: store(null).s, runAi: ai })).toEqual({ notFound: true });
    expect(ai).not.toHaveBeenCalled();
  });

  it("asks the AI with the right job, saves both lines, the merged scope and the conversation", async () => {
    const st = store(request({ scope: { title: "Orders" } }));
    const ai = runAi(ok(answer("Which shop system do you use?", { scope: { task: "Copy orders", offer: "ai_fibers", offer_reason: "A separate task" }, ready: false })));
    const result = await interviewTurn(input, { store: st.s, runAi: ai, now: () => new Date("2026-12-12T10:00:00Z") });
    expect(result).toEqual({ mode: "ai", reply: "Which shop system do you use?", ready: false,
      scope: { title: "Orders", task: "Copy orders", offer: "ai_fibers", offer_reason: "A separate task" } });
    const call = ai.mock.calls[0][0];
    expect(call).toMatchObject({ job: "new_work_interview", orgId: "org-a" });
    expect(call.instructions.startsWith("RULES")).toBe(true);
    expect(call.instructions).toContain(SAY_YOU_ARE_AI);
    expect(call.messages).toEqual([{ role: "user", content: input.message }]);
    expect(st.saved).toEqual([{
      entries: [{ role: "user", text: input.message, at: "2026-12-12T10:00:00.000Z" },
        { role: "assistant", text: "Which shop system do you use?", at: "2026-12-12T10:00:00.000Z" }],
      scope: { title: "Orders", task: "Copy orders", offer: "ai_fibers", offer_reason: "A separate task" }, conversation: "conv-1",
    }]);
  });

  it("no agreement to the AI notice: the plain form, and nothing goes to the AI", async () => {
    const st = store(request());
    const ai = runAi();
    expect(await interviewTurn({ ...input, withoutAi: true }, { store: st.s, runAi: ai })).toEqual({ mode: "form" });
    expect(st.saved[0]).toMatchObject({ mode: "form", scope: { task: input.message } });
    expect(ai).not.toHaveBeenCalled();
  });

  it("paused AI: switches to the form, keeps the answer as the task; nobody sees an error", async () => {
    const st = store(request());
    expect(await interviewTurn(input, { store: st.s, runAi: runAi(PAUSED) })).toEqual({ mode: "form" });
    expect(st.saved[0]).toMatchObject({ mode: "form", scope: { task: input.message } });
    // Already on the form, or no instructions: no AI call at all.
    const ai = runAi();
    expect(await interviewTurn(input, { store: store(request({ mode: "form" })).s, runAi: ai })).toEqual({ mode: "form" });
    expect(await interviewTurn(input, { store: store(request(), null).s, runAi: ai })).toEqual({ mode: "form" });
    expect(ai).not.toHaveBeenCalled();
  });

  it("a price is asked for once more; a clean second answer is used", async () => {
    const st = store(request());
    const ai = runAi(ok(answer("That would be about $3,000.", { scope: {} })), ok(answer("The team will quote it. Which tools?", { scope: {} })));
    const result = await interviewTurn(input, { store: st.s, runAi: ai });
    expect(result).toMatchObject({ mode: "ai", reply: "The team will quote it. Which tools?" });
    expect(ai).toHaveBeenCalledTimes(2);
    expect(ai.mock.calls[1][0].conversationId).toBe("conv-1");
    expect(st.audits).toEqual([]);
  });

  it("a price twice: the fixed line, failing scope parts dropped, and an audit entry", async () => {
    const st = store(request());
    const bad = ok(answer("Roughly $3,000.", { scope: { task: "Copy orders", summary: "About $3,000 of work" } }));
    const result = await interviewTurn(input, { store: st.s, runAi: runAi(bad, bad) });
    expect(result).toEqual({ mode: "ai", reply: QUOTED_PRICE_FALLBACK, ready: false, scope: { task: "Copy orders" } });
    expect(st.audits).toEqual(["ai.price_fallback"]);
  });
});

describe("quote draft", () => {
  const sent = request({
    status: "submitted",
    transcript: [{ role: "user", text: "We copy 40 orders a day, budget $5,000" }, { role: "assistant", text: "Which tools?" }],
    scope: { title: "Order copier", task: "Copy orders", offer: "ai_fibers" },
  });
  const input = { requestId: "req-1", staffId: "staff-1" };

  it("only a sent request without a quote", async () => {
    const ai = runAi();
    expect(await draftQuote(input, { store: store(request()).s, runAi: ai })).toEqual({ notReady: true });
    expect(await draftQuote(input, { store: store({ ...sent, quote_id: "q" }).s, runAi: ai })).toEqual({ notReady: true });
    expect(ai).not.toHaveBeenCalled();
  });

  it("drafts lines without prices and links the conversation", async () => {
    const st = store(sent);
    const ai = runAi(ok(answer("", {
      title: "Order copier", scope: "Copy shop orders into the sheet. Budget noted: $5,000.",
      items: [{ offer: "ai_fibers", description: "Order copier", quantity: 1 }],
    }), "qconv"));
    expect(await draftQuote(input, { store: st.s, runAi: ai })).toEqual({ quoteId: "quote-1" });
    expect(ai.mock.calls[0][0]).toMatchObject({ job: "quote_draft", orgId: "org-a" });
    expect(ai.mock.calls[0][0].messages[0].content).toContain("Client: We copy 40 orders a day");
    expect(st.quotes).toEqual([{
      conversationId: "qconv",
      draft: { source: "ai", title: "Order copier", scope: "Copy shop orders into the sheet. Budget noted: $5,000.",
        items: [{ offer: "ai_fibers", description: "Order copier", quantity: 1 }] },
    }]);
    expect(JSON.stringify(st.quotes)).not.toMatch(/price/i);
  });

  it.each([
    ["never agreed to the AI", null],
    ["agreed only after this request", "2027-01-03T12:00:00Z"],
  ])("a client who used the form and %s: drafted from their own words, no AI", async (_when, agreedAt) => {
    const ai = runAi();
    const st = store({ ...sent, mode: "form" }, "RULES", agreedAt);
    expect(await draftQuote(input, { store: st.s, runAi: ai })).toEqual({ quoteId: "quote-1" });
    expect(st.quotes[0].draft).toMatchObject({ source: "staff", scope: "Task: Copy orders" });
    expect(ai).not.toHaveBeenCalled();
  });

  it("paused AI: nothing is drafted; the request is marked so staff see 'AI is paused'", async () => {
    const st = store(sent);
    expect(await draftQuote(input, { store: st.s, runAi: runAi(PAUSED) })).toEqual({ paused: true });
    expect(st.paused).toEqual(["req-1"]);
    expect(st.quotes).toEqual([]);
    const noPrompt = store(sent, null);
    expect(await draftQuote(input, { store: noPrompt.s, runAi: runAi() })).toEqual({ paused: true });
  });

  it("an invented price twice: the fixed line as the scope, clean lines, and an audit entry", async () => {
    const st = store(sent);
    const bad = ok(answer("", { title: "Order copier", scope: "About $8,000 in total.",
      items: [{ offer: "ai_fibers", description: "Copier at $8,000" }] }));
    expect(await draftQuote(input, { store: st.s, runAi: runAi(bad, bad) })).toEqual({ quoteId: "quote-1" });
    expect(st.quotes[0].draft).toEqual({ source: "ai", title: "Order copier", scope: QUOTED_PRICE_FALLBACK,
      items: [{ offer: "ai_fibers", description: "", quantity: 1 }] });
    expect(st.audits).toEqual(["ai.price_fallback"]);
  });

  it("no usable lines: the offer the interview proposed becomes one unpriced line", async () => {
    const st = store(sent);
    await draftQuote(input, { store: st.s, runAi: runAi(ok(answer("", { title: "T", scope: "S", items: [] }))) });
    expect(st.quotes[0].draft.items).toEqual([{ offer: "ai_fibers", description: "", quantity: 1 }]);
  });

  it("by hand (AI paused): the client's own scope, no AI", async () => {
    const st = store(sent);
    expect(await draftQuoteByHand(input, { store: st.s })).toEqual({ quoteId: "quote-1" });
    expect(st.quotes[0]).toEqual({ conversationId: null, draft: {
      source: "staff", title: "Order copier", scope: "Task: Copy orders", items: [{ offer: "ai_fibers", description: "", quantity: 1 }],
    } });
  });
});

describe("new request alert", () => {
  it("goes to the recipients the database names, never the person who sent it, linking the team page", async () => {
    const db = { rpc: vi.fn(async () => ({ data: [{ user_id: "m1" }, { user_id: "m1" }, { user_id: "actor" }], error: null })) };
    const plan = await newWorkAlertPlan({ type: "newWorkSubmitted", orgId: "org-a", requestId: "req-1", actorId: "actor" }, db,
      async () => "Client A");
    expect(db.rpc).toHaveBeenCalledWith("new_work_alert_recipients", { p_org: "org-a" });
    expect(plan).toEqual([{ userId: "m1", alert: {
      kind: "projects", title: "Client A sent a new work request", body: expect.any(String), link: "/team/new-work/req-1", orgId: "org-a",
    } }]);
  });
});
