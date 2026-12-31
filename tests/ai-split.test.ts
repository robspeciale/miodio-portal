// Unit tests for split-test assignment and practice runs inside runAiJob
// (src/lib/ai/picking.ts, src/lib/ai/run.ts) and the practice runner
// (src/lib/ai/practice.ts). Everything outside is pretend: an in-memory
// store and a pretend provider, so nothing leaves the machine.
// Covers: the split is deterministic and follows the share; a conversation
// stays on its side for every later reply (sticky); the saver point and the
// cap pause the test; practice runs use the chosen model, are marked
// practice, never join a test, and cannot be mixed with real conversations.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/ai/store", () => ({ realAiDeps: () => { throw new Error("no real deps in tests"); } }));
// The practice runner imports the real stores only to build instructions;
// these tests pass their own instructions.
vi.mock("../src/lib/intake/store", () => ({ realChatDeps: () => { throw new Error("not in tests"); } }));
vi.mock("../src/lib/new-work/store", () => ({ realInterviewDeps: () => { throw new Error("not in tests"); } }));

import { pickModel, splitArm, type RunningExperiment } from "../src/lib/ai/picking";
import { runAiJob, type AiDeps, type AiStore, type ModelRow, type RunAiJobInput, type RunAiJobResult } from "../src/lib/ai/run";
import { runPractice } from "../src/lib/ai/practice";
import { paceNote } from "../src/lib/intake/pace";

const EXP: RunningExperiment = { id: "exp-1", model_a_id: "neon", model_b_id: "opus", share_b_percent: 50 };
const settings = { default_model_id: "opus", backup_model_id: "sonnet", saver_model_id: "sonnet" };
const own = { model_id: "neon", backup_model_id: "opus", keep_own_on_saver: false };
const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);

describe("splitArm", () => {
  it("is deterministic: the same test and conversation always give the same side", () => {
    for (const c of ids(50)) expect(splitArm("exp-1", c, 50)).toBe(splitArm("exp-1", c, 50));
  });

  it("follows the share: about half at 50%, about a fifth at 20%, all A at 0 and all B at 100", () => {
    const list = ids(4000);
    const b50 = list.filter((c) => splitArm("exp-1", c, 50) === "b").length / list.length;
    const b20 = list.filter((c) => splitArm("exp-1", c, 20) === "b").length / list.length;
    expect(b50).toBeGreaterThan(0.46);
    expect(b50).toBeLessThan(0.54);
    expect(b20).toBeGreaterThan(0.17);
    expect(b20).toBeLessThan(0.23);
    expect(list.every((c) => splitArm("exp-1", c, 0) === "a")).toBe(true);
    expect(list.every((c) => splitArm("exp-1", c, 100) === "b")).toBe(true);
  });

  it("a new test splits the same conversations afresh", () => {
    const list = ids(200);
    const differ = list.filter((c) => splitArm("exp-1", c, 50) !== splitArm("exp-2", c, 50)).length;
    expect(differ).toBeGreaterThan(50);
  });
});

describe("pickModel with a split test", () => {
  const conv = ids(400).find((c) => splitArm("exp-1", c, 50) === "b")!;
  const convA = ids(400).find((c) => splitArm("exp-1", c, 50) === "a")!;

  it("places a new conversation on its side and says so", () => {
    expect(pickModel({ assignment: own, settings, saverOn: false, conversationId: conv, experiment: EXP }))
      .toEqual({ modelId: "opus", backupModelId: null, saver: false, experimentId: "exp-1", arm: "b" });
    expect(pickModel({ assignment: own, settings, saverOn: false, conversationId: convA, experiment: EXP }))
      .toEqual({ modelId: "neon", backupModelId: "opus", saver: false, experimentId: "exp-1", arm: "a" });
  });

  it("is sticky: a saved conversation keeps its model whatever the test says", () => {
    expect(pickModel({ assignment: own, settings, saverOn: false, saved: { model_id: "neon", saver: false }, experiment: EXP, conversationId: conv }))
      .toMatchObject({ modelId: "neon", experimentId: null, arm: null });
  });

  it("pauses while the saver is on (saver model, or the job's own model when it keeps it)", () => {
    expect(pickModel({ assignment: own, settings, saverOn: true, conversationId: conv, experiment: EXP }))
      .toMatchObject({ modelId: "sonnet", saver: true, experimentId: null, arm: null });
    expect(pickModel({ assignment: { ...own, keep_own_on_saver: true }, settings, saverOn: true, conversationId: conv, experiment: EXP }))
      .toMatchObject({ modelId: "neon", saver: false, experimentId: null, arm: null });
  });

  it("a practice run uses the chosen model and never joins the test", () => {
    expect(pickModel({ assignment: own, settings, saverOn: true, conversationId: conv, experiment: EXP, practiceModelId: "haiku" }))
      .toEqual({ modelId: "haiku", backupModelId: "opus", saver: false, experimentId: null, arm: null });
  });
});

// ---------------------------------------------------------------------
// End to end through runAiJob
// ---------------------------------------------------------------------
const MODELS: ModelRow[] = ["neon", "opus", "sonnet", "haiku"].map((id) => ({
  id, provider: "anthropic", api_model_id: `m-${id}`, name: id, active: true,
  input_micro_usd: 1_000_000, output_micro_usd: 1_000_000, cached_micro_usd: 0,
}));

function setup(spendMicro = 0) {
  const conversations = new Map<string, Record<string, unknown> & { id: string; cost_micro_usd: number }>();
  const usage: Record<string, unknown>[] = [];
  const loadExperiment = vi.fn(async () => EXP);
  const store: AiStore = {
    loadSettings: async () => ({ ...settings, monthly_cap_cents: 15_000, alert_percents: [50, 80], saver_percent: 80, conversation_limit_cents: 200 }),
    loadAssignment: async () => own,
    loadModel: async (id) => MODELS.find((m) => m.id === id) ?? null,
    loadMonth: async () => ({ cost_micro_usd: spendMicro, events: ["alert_50", "alert_80", "saver_on", "paused"] }),
    loadConversation: async (id) => (conversations.get(id) as never) ?? null,
    loadExperiment,
    createConversation: async (row) => { conversations.set(row.id, { ...row, cost_micro_usd: 0 }); return row.id; },
    insertUsage: async (row) => { usage.push(row); },
    recordCapEvent: async () => false,
    alertRecipients: async () => [],
    providerKey: async () => "key",
  };
  const callModel = vi.fn(async (req: { apiModelId: string }) => ({
    text: `from ${req.apiModelId}`, firstReplyMs: 100, tokens: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 10 },
  }));
  let n = 0;
  const deps: AiDeps = { store, callModel, notify: async () => undefined, newId: () => ids(400)[n++] };
  return { deps, conversations, usage, loadExperiment, callModel };
}
const ask = (extra: Partial<RunAiJobInput> = {}): RunAiJobInput =>
  ({ job: "intake_chat", instructions: "FIXED", messages: [{ role: "user", content: "Hi" }], ...extra });

describe("runAiJob and split tests", () => {
  it("saves the side on the new conversation and keeps the model for every later reply", async () => {
    const t = setup();
    const first = await runAiJob(ask(), t.deps);
    if (!("ok" in first)) throw new Error("expected an answer");
    const saved = t.conversations.get(first.conversationId)!;
    const arm = splitArm("exp-1", first.conversationId, 50);
    expect(saved).toMatchObject({ experiment_id: "exp-1", arm, is_practice: false, model_id: arm === "b" ? "opus" : "neon" });
    // Later replies: the saved model, and the test is not even asked again.
    t.loadExperiment.mockClear();
    for (let i = 0; i < 3; i++) {
      const next = await runAiJob(ask({ conversationId: first.conversationId }), t.deps);
      expect(next).toMatchObject({ ok: true, modelId: saved.model_id });
    }
    expect(t.loadExperiment).not.toHaveBeenCalled();
  });

  it("places many conversations on both sides", async () => {
    const t = setup();
    for (let i = 0; i < 40; i++) await runAiJob(ask(), t.deps);
    const arms = [...t.conversations.values()].map((c) => c.arm);
    expect(arms.filter((a) => a === "a").length).toBeGreaterThan(5);
    expect(arms.filter((a) => a === "b").length).toBeGreaterThan(5);
  });

  it("from the saver point nobody is placed in the test", async () => {
    const t = setup(125_000_000);   // $125 of a $150 cap: past the 80% saver point
    const r = await runAiJob(ask(), t.deps);
    expect(r).toMatchObject({ ok: true, modelId: "sonnet", isSaver: true });
    expect([...t.conversations.values()][0]).toMatchObject({ experiment_id: null, arm: null });
    expect(t.loadExperiment).not.toHaveBeenCalled();
  });

  it("at the cap no call is made and no conversation starts", async () => {
    const t = setup(150_000_000);
    expect(await runAiJob(ask(), t.deps)).toEqual({ paused: true, reason: "cap", conversationId: undefined });
    expect(t.conversations.size).toBe(0);
    expect(t.callModel).not.toHaveBeenCalled();
  });
});

describe("runAiJob and practice runs", () => {
  it("uses the chosen model, marks the conversation and the cost row as practice, joins no test and links nothing", async () => {
    const t = setup();
    const r = await runAiJob(ask({ practiceModelId: "haiku", orgId: "org-1", intakeSessionId: "s-1", threadId: "t-1" }), t.deps);
    expect(r).toMatchObject({ ok: true, modelId: "haiku" });
    expect([...t.conversations.values()][0]).toMatchObject({
      is_practice: true, experiment_id: null, arm: null, org_id: null, intake_session_id: null, thread_id: null,
    });
    expect(t.usage[0]).toMatchObject({ is_practice: true, model_id: "haiku" });
    expect(t.loadExperiment).not.toHaveBeenCalled();
  });

  it("still counts toward the cap: no practice call at 100%", async () => {
    const t = setup(150_000_000);
    expect(await runAiJob(ask({ practiceModelId: "haiku" }), t.deps)).toMatchObject({ paused: true, reason: "cap" });
  });

  it("a practice conversation cannot be continued as a real one, nor the other way round", async () => {
    const t = setup();
    const p = await runAiJob(ask({ practiceModelId: "haiku" }), t.deps);
    const real = await runAiJob(ask(), t.deps);
    if (!("ok" in p) || !("ok" in real)) throw new Error("expected answers");
    expect(await runAiJob(ask({ conversationId: p.conversationId }), t.deps)).toEqual({ paused: true, reason: "unavailable" });
    expect(await runAiJob(ask({ conversationId: real.conversationId, practiceModelId: "haiku" }), t.deps))
      .toEqual({ paused: true, reason: "unavailable" });
  });
});

describe("runPractice", () => {
  const answer = (text: string, conversationId = "c-1"): RunAiJobResult => ({
    ok: true, text, conversationId, modelId: "haiku", modelName: "Haiku", isBackup: false, isSaver: false,
    tokens: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, costMicroUsd: 12, firstReplyMs: 90,
  });

  it("sends each message with the conversation so far, hides the JSON block, and flags an unlisted price", async () => {
    const runAi = vi.fn(async (input: RunAiJobInput) =>
      input.messages.length === 2 ? answer("Hello there!\n```json\n{}\n```") : answer("That would be $9,999."));
    const r = await runPractice(
      { job: "intake_chat", modelId: "haiku", history: [], messages: ["Hi", "What does it cost?"] },
      { setup: { instructions: "RULES", allowedCents: [150000] }, runAi },
    );
    expect(runAi).toHaveBeenCalledTimes(2);
    expect(runAi.mock.calls[0][0]).toMatchObject({ job: "intake_chat", practiceModelId: "haiku", instructions: "RULES", someoneWaits: true });
    expect(runAi.mock.calls[1][0]).toMatchObject({ conversationId: "c-1", messages: [
      { role: "user", content: "Hi" }, { role: "assistant", content: "Hello there!" }, { role: "user", content: "What does it cost?" },
      { role: "user", content: paceNote(2) }, // the real chat's reminder, after the conversation
    ] });
    expect(r.transcript.map((e) => [e.role, e.text, e.role === "model" ? e.priceFlag : null])).toEqual([
      ["visitor", "Hi", null], ["model", "Hello there!", false],
      ["visitor", "What does it cost?", null], ["model", "That would be $9,999.", true],
    ]);
    expect(r.paused).toBeNull();
  });

  it("stops at the first paused answer and says why", async () => {
    const runAi = vi.fn(async () => ({ paused: true as const, reason: "conversation_limit" as const, conversationId: "c-9" }));
    const r = await runPractice(
      { job: "assistant", modelId: "haiku", history: [], messages: ["One", "Two"] },
      { setup: { instructions: "I", allowedCents: [] }, runAi },
    );
    expect(runAi).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ conversationId: "c-9", transcript: [{ role: "visitor", text: "One" }], paused: "conversation_limit" });
  });
});
