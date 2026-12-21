// MCC bots part 3: drafting bots from the client's website chat.
// chatNotes (src/lib/bots/chat-notes.ts) turns the saved transcript into
// notes; proposeBotsFromNotes with source "chat" tells the AI where they
// came from. The chat lines below are FAKE (a made-up cleaning company).
import { describe, expect, it } from "vitest";
import { chatNotes } from "@/lib/bots/chat-notes";
import { buildInstructions, proposeBotsFromNotes, type ProposeInput } from "@/lib/bots/propose";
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
