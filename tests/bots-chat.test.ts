// MCC bots part 3: drafting bots from the client's website chat.
// chatNotes (src/lib/bots/chat-notes.ts) turns the saved transcript into
// notes; proposeBotsFromNotes with source "chat" tells the AI where they
// came from. The chat lines below are FAKE (a made-up cleaning company).
import { describe, expect, it } from "vitest";
import { chatNotes } from "@/lib/bots/chat-notes";
import { buildInstructions, emptyDraftNotice, proposeBotsFromNotes, type ProposeInput } from "@/lib/bots/propose";
import type { RunAiJobInput, RunAiJobResult } from "@/lib/ai/run";

const input = (over: Partial<ProposeInput> = {}): ProposeInput => ({
  orgId: "a0000000-0000-4000-8000-00000000000a", plan: "full", notes: "notes", standard: [], existing: [],
  current: { purpose: null, scope: null, timeline: null }, ...over,
});

describe("website chat as notes", () => {
  it("labels who said what and adds the button answers", () => {
    const r = chatNotes([
      { role: "assistant", text: "Hi! What eats your week?", at: "x" },
      { role: "user", text: "  Chasing unpaid invoices  ", at: "x" },
      { role: "assistant", text: "How many a month?", at: "x" },
    ], { tools: "QuickBooks", buildOrRun: "built", nested: { no: 1 } });
    expect(r).toEqual({ ok: true, text: "Chat: Hi! What eats your week?\nClient: Chasing unpaid invoices\nChat: How many a month?\n\nAnswers the client picked:\n- tools: QuickBooks\n- buildOrRun: built" });
  });

  it("refuses a chat where the client never typed, and bad shapes", () => {
    expect(chatNotes([{ role: "assistant", text: "Hi!" }], {})).toEqual({ ok: false, reason: "empty" });
    expect(chatNotes(null, null)).toEqual({ ok: false, reason: "empty" });
    expect(chatNotes([{ role: "system", text: "x" }, "junk", { role: "user", text: 5 }], [])).toEqual({ ok: false, reason: "empty" });
  });

  it("keeps the newest part of a very long chat", () => {
    const long = Array.from({ length: 300 }, (_, i) => ({ role: "user", text: `line ${i} ${"x".repeat(400)}` }));
    const r = chatNotes(long, {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text.length).toBeLessThanOrEqual(60000);
      expect(r.text).toContain("line 299");
      expect(r.text).not.toContain("line 50 ");
    }
  });
});

describe("drafting bots from the chat", () => {
  it("tells the AI the notes are the client's chat, and labels the message", async () => {
    expect(buildInstructions("Rules.", input({ source: "chat" }))).toContain("the client's own chat on the MioDio website");
    expect(buildInstructions("Rules.", input())).not.toContain("MioDio website");
    const calls: RunAiJobInput[] = [];
    const runAi = async (i: RunAiJobInput): Promise<RunAiJobResult> => {
      calls.push(i);
      return { ok: true, text: '{"bots":[{"name":"Invoice Chaser","description":"Sends polite reminders.","standard":false}],"purpose":"","scope":"","timeline":""}', conversationId: "c", modelId: "m", modelName: "M" } as RunAiJobResult;
    };
    const r = await proposeBotsFromNotes(input({ source: "chat", notes: "Client: invoices" }), { runAi, loadInstructions: async () => null });
    expect(calls[0].messages[0].content).toBe("WEBSITE CHAT WITH THE CLIENT\n\nClient: invoices");
    expect("bots" in r && r.bots.map((b) => b.name)).toEqual(["Invoice Chaser"]);
  });
});

// Rob's MD-1006 test (2026-12-21): a second click with all 4 bots already on
// the proposal. The AI is told not to repeat them, so it answers with no bots
// at all, and the fields are already filled: that is "nothing new", not
// "found no bots".
describe("a draft with nothing new to add", () => {
  const ai = (text: string) => async (): Promise<RunAiJobResult> =>
    ({ ok: true, text, conversationId: "c", modelId: "m", modelName: "M" } as RunAiJobResult);
  const filled = { purpose: "p", scope: "s", timeline: "t" };
  const four = ["Lead Responder", "Booking and Reminders", "Invoice Chaser", "Review Requester"].map((name) => ({ name, standard_bot_id: null }));

  it("says nothing new when the AI returns no bots for a proposal that has bots", async () => {
    const r = await proposeBotsFromNotes(input({ source: "chat", existing: four, current: filled }),
      { runAi: ai('{"bots":[],"purpose":"x","scope":"y","timeline":"z"}'), loadInstructions: async () => null });
    expect("bots" in r && emptyDraftNotice(r, four.length)).toBe("noNewBots");
  });

  it("says nothing new when every bot it returns is already there", async () => {
    const r = await proposeBotsFromNotes(input({ source: "chat", existing: four, current: filled }),
      { runAi: ai('{"bots":[{"name":"Invoice chaser","description":"d","standard":false}],"purpose":"","scope":"","timeline":""}'), loadInstructions: async () => null });
    expect("bots" in r && emptyDraftNotice(r, four.length)).toBe("noNewBots");
  });

  it("says found no bots for an empty proposal, or an answer it can't read", async () => {
    const none = await proposeBotsFromNotes(input({ current: filled }),
      { runAi: ai('{"bots":[],"purpose":"","scope":"","timeline":""}'), loadInstructions: async () => null });
    expect("bots" in none && emptyDraftNotice(none, 0)).toBe("noBotsFound");
    const junk = await proposeBotsFromNotes(input({ existing: four, current: filled }),
      { runAi: ai("sorry"), loadInstructions: async () => null });
    expect("bots" in junk && emptyDraftNotice(junk, four.length)).toBe("noBotsFound");
  });
});

// The automatic draft (src/lib/bots/chat-quote.ts) with a pretend store.
import { chatPlan, draftMccQuoteFromChat, type ChatForQuote } from "@/lib/bots/chat-quote";

describe("automatic MCC draft from the chat", () => {
  const chat = (over: Partial<ChatForQuote> = {}): ChatForQuote => ({
    orgId: "a0000000-0000-4000-8000-00000000000a", hasQuote: false, recommended: ["ai_fibers", "mcc_starter"],
    transcript: [{ role: "user", text: "Invoices take hours" }], answers: {}, ...over,
  });
  const ANSWER = '{"bots":[{"name":"Invoice Chaser","description":"Sends polite reminders.","standard":false}],"purpose":"Save hours","scope":"","timeline":""}';
  function world(c: ChatForQuote | null, answer: RunAiJobResult = { ok: true, text: ANSWER, conversationId: "c", modelId: "m", modelName: "M" } as RunAiJobResult) {
    const saved: unknown[][] = [];
    let asked = 0;
    return {
      saved, asked: () => asked,
      deps: {
        runAi: async () => { asked++; return answer; },
        store: {
          loadChat: async () => c, loadStandard: async () => [], loadInstructions: async () => null,
          saveQuote: async (...args: unknown[]) => { saved.push(args); return "q1"; },
        },
      },
    };
  }

  it("picks the first MCC plan the chat recommended", () => {
    expect(chatPlan(["ai_fibers", "mcc_full", "mcc_starter"])).toEqual({ offer: "mcc_full", plan: "full" });
    expect(chatPlan(["custom_software"])).toBeNull();
  });

  it("saves a draft with the plan, the filled purpose and the suggested bots", async () => {
    const w = world(chat());
    expect(await draftMccQuoteFromChat("s1", w.deps)).toEqual({ quoteId: "q1", bots: 1 });
    expect(w.saved).toEqual([["s1", "mcc_starter", { purpose: "Save hours" },
      [{ name: "Invoice Chaser", description: "Sends polite reminders.", standard_bot_id: null }]]]);
  });

  it("does nothing without a company, with a draft already, without MCC or without the client's words", async () => {
    for (const [c, why] of [
      [chat({ orgId: null }), "noCompany"], [chat({ hasQuote: true }), "hasQuote"],
      [chat({ recommended: ["ai_fibers"] }), "notMcc"], [chat({ transcript: [] }), "noWords"],
    ] as const) {
      const w = world(c);
      expect(await draftMccQuoteFromChat("s1", w.deps)).toEqual({ skipped: why });
      expect(w.asked()).toBe(0);
      expect(w.saved).toEqual([]);
    }
  });

  it("saves nothing when the AI is paused", async () => {
    const w = world(chat(), { paused: true, reason: "cap" } as RunAiJobResult);
    expect(await draftMccQuoteFromChat("s1", w.deps)).toEqual({ paused: true });
    expect(w.saved).toEqual([]);
  });
});
