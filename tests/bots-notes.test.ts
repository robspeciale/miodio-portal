// MCC bots part 2: reading Strategy Session notes (src/lib/bots/notes-file.ts)
// and turning the AI's answer into suggested bots (src/lib/bots/propose.ts).
// The notes file in tests/fixtures is FAKE (a made-up cleaning company).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readNotes } from "@/lib/bots/notes-file";
import { buildInstructions, planBots, proposeBotsFromNotes, type ProposeInput } from "@/lib/bots/propose";
import type { RunAiJobInput, RunAiJobResult } from "@/lib/ai/run";

const fixture = readFileSync(join(__dirname, "fixtures", "strategy-session-notes.docx"));
const STD = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Lead Responder", description: "Answers new leads fast and books calls." },
  { id: "22222222-2222-4222-8222-222222222222", name: "Review Booster", description: "Asks happy clients for reviews." },
];
const input = (over: Partial<ProposeInput> = {}): ProposeInput => ({
  orgId: "a0000000-0000-4000-8000-00000000000a", plan: "full", notes: "notes", standard: STD, existing: [],
  current: { purpose: null, scope: "Team wrote this", timeline: null }, ...over,
});
// A pretend runAiJob that answers each call with the next text.
function fakeAi(...texts: string[]) {
  const calls: RunAiJobInput[] = [];
  const runAi = async (i: RunAiJobInput): Promise<RunAiJobResult> => {
    calls.push(i);
    return { ok: true, text: texts[calls.length - 1] ?? "", conversationId: "c1", modelId: "m", modelName: "M" } as RunAiJobResult;
  };
  return { calls, deps: { runAi, loadInstructions: async () => "Team rules." } };
}

describe("reading notes files", () => {
  it("reads the words out of a real .docx", () => {
    const r = readNotes("Brightside notes.DOCX", fixture);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text).toContain("Brightside Cleaning Co.");
      expect(r.text).toContain("Polite reminders for unpaid invoices");
      expect(r.text).not.toMatch(/<w:/);
    }
  });
  it("reads .txt and .md, and refuses PDFs, empty and huge files", () => {
    expect(readNotes("a.txt", new TextEncoder().encode("Hello\r\n\r\n\r\n\r\nthere"))).toEqual({ ok: true, text: "Hello\n\nthere" });
    expect(readNotes("a.pdf", new Uint8Array([1]))).toEqual({ ok: false, reason: "unsupported" });
    expect(readNotes("a.md", new TextEncoder().encode("   "))).toEqual({ ok: false, reason: "empty" });
    expect(readNotes("a.txt", new Uint8Array(3 * 1024 * 1024 + 1))).toEqual({ ok: false, reason: "tooBig" });
    expect(readNotes("a.docx", new TextEncoder().encode("not a zip"))).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("drafting bots from notes", () => {
  it("tells the AI the plan's limit, the standard list and the bots already there", () => {
    const text = buildInstructions("Team rules.", input({ plan: "starter", existing: [{ name: "Inbox", standard_bot_id: null }] }));
    expect(text).toMatch(/^Team rules\./);
    expect(text).toContain("at most 5 bots in total");
    expect(text).toContain("propose at most 4");
    expect(text).toContain("- Lead Responder: Answers new leads fast");
    expect(text).toContain("- Inbox");
    expect(buildInstructions(null, input())).toContain("usually no more than about 20");
  });

  it("matches standard bots by name, skips repeats, and keeps Starter within 5", () => {
    const answer = {
      bots: [
        { name: "lead responder", description: "AI words", standard: true },
        { name: "Payment Reminders", description: "Chases unpaid invoices.", standard: false },
        { name: "Inbox", description: "dup", standard: false },
        { name: "A", description: "a", standard: false }, { name: "B", description: "b", standard: false },
        { name: "C", description: "c", standard: false },
      ],
      purpose: "", scope: "", timeline: "",
    };
    const full = planBots(answer, input({ existing: [{ name: "Inbox", standard_bot_id: null }] }));
    // The standard bot takes its own name and words, and its link.
    expect(full.bots[0]).toEqual({ name: "Lead Responder", description: STD[0].description, standard_bot_id: STD[0].id });
    expect(full.bots.map((b) => b.name)).toEqual(["Lead Responder", "Payment Reminders", "A", "B", "C"]);
    expect(full.skipped).toBe(1);
    const starter = planBots(answer, input({ plan: "starter", existing: [{ name: "Inbox", standard_bot_id: null }, { name: "X", standard_bot_id: null }] }));
    expect(starter.bots).toHaveLength(3);
    expect(starter.skipped).toBe(3);
  });

  it("fills only the empty fields, and asks again when the answer has a price", async () => {
    const priced = JSON.stringify({ bots: [{ name: "Sales", description: "Only $99 a month", standard: false }], purpose: "p", scope: "s", timeline: "t" });
    const clean = JSON.stringify({ bots: [{ name: "Sales", description: "Follows up on leads.", standard: false }], purpose: "Grow", scope: "s", timeline: "Step 1" });
    const { calls, deps } = fakeAi(priced, `Here you go:\n${clean}`);
    const out = await proposeBotsFromNotes(input(), deps);
    expect(calls).toHaveLength(2);
    expect(calls[0].job).toBe("quote_draft");
    expect(out).toEqual({ bots: [{ name: "Sales", description: "Follows up on leads.", standard_bot_id: null }],
      fill: { purpose: "Grow", timeline: "Step 1" }, skipped: 0, priceDropped: false, answered: true });
  });

  it("drops what still carries a price after the second try", async () => {
    const priced = JSON.stringify({ bots: [{ name: "Sales", description: "$99 a month", standard: false }, { name: "Ops", description: "Runs ops.", standard: false }], purpose: "Save $500", scope: "", timeline: "" });
    const { deps } = fakeAi(priced, priced);
    const out = await proposeBotsFromNotes(input(), deps);
    expect(out).toMatchObject({ bots: [{ name: "Ops" }], fill: {}, priceDropped: true });
  });

  it("passes a pause through without drafting anything", async () => {
    const deps = { runAi: async () => ({ paused: true, reason: "cap" }) as RunAiJobResult, loadInstructions: async () => null };
    expect(await proposeBotsFromNotes(input(), deps)).toEqual({ paused: "cap" });
  });
});
