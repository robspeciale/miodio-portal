// Unit tests for runAiJob (src/lib/ai/run.ts), the one door every AI
// feature goes through. The database, the providers and the alerts are all
// pretend (a small in-memory store), so nothing leaves the machine.
// Covers: model picking end to end, the cap (alerts at 50% and 80% once,
// saver at 80%, pause at 100% with no call), the per-conversation limit,
// retry then backup, the cost row, the daily projection and the key test.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The real store would need Supabase; these tests always pass their own.
vi.mock("../src/lib/ai/store", () => ({ realAiDeps: () => { throw new Error("no real deps in tests"); } }));

import { checkProjection, runAiJob, testProviderKey, type AiDeps, type AiStore, type ModelRow, type SettingsRow, type UsageRow } from "../src/lib/ai/run";
import { ModelCallError, type ModelRequest } from "../src/lib/ai/providers";
import type { AiJob } from "../src/lib/ai/jobs";
import { modelsInUse, type Assignment } from "../src/lib/ai/picking";

const usd = (d: number) => Math.round(d * 1_000_000);
const NOW = new Date("2026-12-12T12:00:00Z");
const MONTH = "2026-12-01";

const MODELS: ModelRow[] = [
  { id: "opus", provider: "anthropic", api_model_id: "claude-opus-5-5", name: "Claude Opus 5.5", active: true,
    input_micro_usd: 4_000_000, output_micro_usd: 20_000_000, cached_micro_usd: 200_000 },
  { id: "sonnet", provider: "anthropic", api_model_id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", active: true,
    input_micro_usd: 2_000_000, output_micro_usd: 10_000_000, cached_micro_usd: 100_000 },
  { id: "haiku", provider: "anthropic", api_model_id: "claude-haiku-5-5", name: "Claude Haiku 5.5", active: true,
    input_micro_usd: 100_000, output_micro_usd: 500_000, cached_micro_usd: 10_000 },
  { id: "sol", provider: "openai", api_model_id: "gpt-6.2-sol", name: "GPT-6.2 Sol", active: true,
    input_micro_usd: 2_000_000, output_micro_usd: 10_000_000, cached_micro_usd: 100_000 },
  { id: "luna", provider: "openai", api_model_id: "gpt-6-luna", name: "GPT-6 Luna", active: true,
    input_micro_usd: 100_000, output_micro_usd: 500_000, cached_micro_usd: 10_000 },
  { id: "neon", provider: "google", api_model_id: "gemini-4-neon", name: "Gemini 4 Neon", active: true,
    input_micro_usd: 3_000_000, output_micro_usd: 15_000_000, cached_micro_usd: 150_000 },
  { id: "hydrogen", provider: "google", api_model_id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", active: true,
    input_micro_usd: 1_500_000, output_micro_usd: 7_500_000, cached_micro_usd: 75_000 },
];

// The starting setup from the migration.
const ASSIGNMENTS: Record<AiJob, Assignment> = {
  intake_chat: { model_id: "neon", backup_model_id: "opus", keep_own_on_saver: false },
  session_brief: { model_id: "neon", backup_model_id: "opus", keep_own_on_saver: false },
  assistant: { model_id: "sol", backup_model_id: "hydrogen", keep_own_on_saver: false },
  new_work_interview: { model_id: "sol", backup_model_id: "hydrogen", keep_own_on_saver: false },
  quote_draft: { model_id: null, backup_model_id: null, keep_own_on_saver: false },
  background: { model_id: "haiku", backup_model_id: "luna", keep_own_on_saver: true },
  translation: { model_id: "haiku", backup_model_id: "luna", keep_own_on_saver: true },
};

// An in-memory stand-in for the database, behaving like the migration:
// a usage row adds up into the month and the conversation; a cap event
// fires once a month.
function fakeStore(start: { spend?: number; events?: string[] } = {}) {
  const settings: SettingsRow = {
    default_model_id: "opus", backup_model_id: "sonnet", saver_model_id: "sonnet",
    monthly_cap_cents: 15_000, alert_percents: [50, 80], saver_percent: 80, conversation_limit_cents: 200,
  };
  const month = { cost_micro_usd: start.spend ?? 0, events: [...(start.events ?? [])] };
  const conversations = new Map<string, { id: string; job: AiJob; model_id: string; saver: boolean; cost_micro_usd: number; org_id: string | null }>();
  const usage: UsageRow[] = [];
  const capEvents: string[] = [];
  const keys: Record<string, string | null> = { anthropic: "sk-ant", openai: "sk-oai", google: "g-key" };
  let next = 1;
  const store: AiStore = {
    loadSettings: async () => settings,
    loadAssignment: async (job) => ASSIGNMENTS[job],
    loadModel: async (id) => MODELS.find((m) => m.id === id) ?? null,
    loadMonth: async (m) => (m === MONTH ? { ...month, events: [...month.events] } : null),
    loadConversation: async (id) => conversations.get(id) ?? null,
    createConversation: async (row) => {
      const id = `conv-${next++}`;
      conversations.set(id, { id, job: row.job, model_id: row.model_id, saver: row.saver, cost_micro_usd: 0, org_id: row.org_id });
      return id;
    },
    insertUsage: async (row) => {
      usage.push(row);
      month.cost_micro_usd += row.cost_micro_usd;
      const c = row.conversation_id ? conversations.get(row.conversation_id) : null;
      if (c) c.cost_micro_usd += row.cost_micro_usd;
    },
    recordCapEvent: async (m, event) => {
      if (month.events.includes(event)) return false;
      month.events.push(event);
      capEvents.push(event);
      return true;
    },
    alertRecipients: async () => ["super-1", "super-2"],
    providerKey: async (provider) => keys[provider] ?? null,
  };
  return { store, settings, month, conversations, usage, capEvents, keys };
}

// A pretend provider: answers with 1,000 fresh + 6,000 cached input and 500
// output tokens, unless told to fail for a model.
type Plan = Record<string, (ModelCallError | "ok")[]>;
function fakeCalls(plan: Plan = {}) {
  const calls: ModelRequest[] = [];
  const callModel = vi.fn(async (req: ModelRequest) => {
    calls.push(req);
    const step = plan[req.apiModelId]?.shift();
    if (step && step !== "ok") throw step;
    return { text: `answer from ${req.apiModelId}`, firstReplyMs: 420, tokens: { inputTokens: 1_000, cachedInputTokens: 6_000, outputTokens: 500 } };
  });
  return { callModel, calls };
}

function setup(start?: { spend?: number; events?: string[] }, plan?: Plan) {
  const fake = fakeStore(start);
  const provider = fakeCalls(plan);
  const notify = vi.fn(async () => undefined);
  const deps: AiDeps = { store: fake.store, callModel: provider.callModel, notify, now: () => NOW };
  return { ...fake, ...provider, notify, deps };
}

const ask = (job: AiJob, conversationId?: string) => ({
  job, conversationId, instructions: "FIXED", messages: [{ role: "user" as const, content: "Hello" }],
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("speed", () => {
  it("looks up what it can at the same time: at most 3 rounds of lookups before the AI is called", async () => {
    const t = setup();
    let rounds = 0, open = false;
    // Lookups started together share one round.
    const timed = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...a: A) => {
      if (!open) { open = true; rounds++; setTimeout(() => { open = false; }, 4); }
      await new Promise((r) => setTimeout(r, 10));
      return f(...a);
    };
    const s = t.deps.store;
    const store: AiStore = { ...s, loadSettings: timed(s.loadSettings), loadMonth: timed(s.loadMonth), loadConversation: timed(s.loadConversation),
      loadAssignment: timed(s.loadAssignment), loadExperiment: timed(async () => null), createConversation: timed(s.createConversation),
      loadModel: timed(s.loadModel), providerKey: timed(s.providerKey) };
    let before = 0;
    const deps: AiDeps = { ...t.deps, store, callModel: (r) => { before = rounds; return t.callModel(r); } };
    const first = await runAiJob(ask("intake_chat"), deps);
    expect(before).toBeLessThanOrEqual(3);
    rounds = 0;
    expect(await runAiJob(ask("intake_chat", (first as { conversationId: string }).conversationId), deps)).toMatchObject({ ok: true });
    expect(before).toBeLessThanOrEqual(3);
  });
});

describe("picking the model", () => {
  it("uses the job's model, saves the choice on a new conversation, and writes the cost row", async () => {
    const t = setup();
    const answer = await runAiJob({ ...ask("assistant"), orgId: "org-a" }, t.deps);
    expect(answer).toMatchObject({ ok: true, text: "answer from gpt-6.2-sol", modelId: "sol", isBackup: false, isSaver: false });
    expect(t.conversations.get("conv-1")).toMatchObject({ job: "assistant", model_id: "sol", saver: false, org_id: "org-a" });
    // GPT-6.2 Sol: 1,000 x $2 + 6,000 x $0.10 + 500 x $10 per million = 2,000 + 600 + 5,000 micro-dollars.
    expect(t.usage).toEqual([{
      job: "assistant", conversation_id: "conv-1", model_id: "sol",
      inputTokens: 1_000, cachedInputTokens: 6_000, outputTokens: 500, first_reply_ms: 420,
      is_backup: false, is_saver: false, is_practice: false,
      input_micro_usd: 2_000_000, output_micro_usd: 10_000_000, cached_micro_usd: 100_000, cost_micro_usd: 7_600,
    }]);
    expect(t.calls[0]).toMatchObject({ provider: "openai", apiModelId: "gpt-6.2-sol", apiKey: "sk-oai", instructions: "FIXED" });
  });

  it("a job with no model of its own uses the settings' fallback", async () => {
    const t = setup();
    expect(await runAiJob(ask("quote_draft"), t.deps)).toMatchObject({ ok: true, modelId: "opus" });
  });

  it("a conversation keeps its model, and the fixed instructions lead every request", async () => {
    const t = setup();
    const first = await runAiJob(ask("intake_chat"), t.deps);
    if (!("ok" in first)) throw new Error("expected an answer");
    t.settings.saver_percent = 1;   // the saver would now take over NEW conversations...
    const second = await runAiJob(ask("intake_chat", first.conversationId), t.deps);
    expect(second).toMatchObject({ ok: true, modelId: "neon", conversationId: first.conversationId });  // ...but not this one
    expect(t.calls.map((c) => c.instructions)).toEqual(["FIXED", "FIXED"]);
    expect(t.conversations.size).toBe(1);
  });

  it("refuses a conversation id that is unknown or belongs to another job", async () => {
    const t = setup();
    expect(await runAiJob(ask("assistant", "nope"), t.deps)).toEqual({ paused: true, reason: "unavailable" });
    const first = await runAiJob(ask("background"), t.deps);
    if (!("ok" in first)) throw new Error("expected an answer");
    expect(await runAiJob(ask("assistant", first.conversationId), t.deps)).toEqual({ paused: true, reason: "unavailable" });
  });
});

describe("the saver", () => {
  it("from 80% of the cap a new conversation uses the saver model, marked as saver", async () => {
    const t = setup({ spend: usd(121), events: ["alert_50", "alert_80", "saver_on"] });
    const answer = await runAiJob(ask("intake_chat"), t.deps);
    expect(answer).toMatchObject({ ok: true, modelId: "sonnet", isSaver: true });
    expect(t.conversations.get("conv-1")).toMatchObject({ model_id: "sonnet", saver: true });
    expect(t.usage[0]).toMatchObject({ model_id: "sonnet", is_saver: true, is_backup: false });
  });

  it("a job flagged to keep its own model keeps it", async () => {
    const t = setup({ spend: usd(121), events: ["alert_50", "alert_80", "saver_on"] });
    expect(await runAiJob(ask("background"), t.deps)).toMatchObject({ ok: true, modelId: "haiku", isSaver: false });
  });

  it("below the saver point the job's own model answers", async () => {
    const t = setup({ spend: usd(119) });
    expect(await runAiJob(ask("intake_chat"), t.deps)).toMatchObject({ ok: true, modelId: "neon", isSaver: false });
  });
});

describe("the cap and its alerts", () => {
  it("crossing 50% alerts every superadmin once, by notify (email and push)", async () => {
    // $74.995 so far; one Neon call (~$0.0144) crosses $75.
    const t = setup({ spend: usd(74.995) });
    await runAiJob(ask("intake_chat"), t.deps);
    expect(t.capEvents).toEqual(["alert_50"]);
    expect(t.notify).toHaveBeenCalledTimes(2);
    expect(t.notify).toHaveBeenCalledWith("super-1", expect.objectContaining({
      title: "AI spending passed 50% of the monthly cap", link: "/team/ai/spending",
    }));
    // A second call over 50% sends nothing more.
    await runAiJob(ask("intake_chat"), t.deps);
    expect(t.capEvents).toEqual(["alert_50"]);
    expect(t.notify).toHaveBeenCalledTimes(2);
  });

  it("crossing 80% alerts once and switches the saver on (recorded, no extra alert)", async () => {
    const t = setup({ spend: usd(119.995), events: ["alert_50"] });
    await runAiJob(ask("intake_chat"), t.deps);
    expect(t.capEvents).toEqual(["alert_80", "saver_on"]);
    expect(t.notify).toHaveBeenCalledTimes(2);   // two superadmins, one alert each
    // The next new conversation gets the saver.
    expect(await runAiJob(ask("intake_chat"), t.deps)).toMatchObject({ modelId: "sonnet", isSaver: true });
    expect(t.notify).toHaveBeenCalledTimes(2);
  });

  it("at 100% no call is made: the job is paused, recorded and alerted once", async () => {
    const t = setup({ spend: usd(150), events: ["alert_50", "alert_80", "saver_on"] });
    expect(await runAiJob(ask("assistant"), t.deps)).toEqual({ paused: true, reason: "cap", conversationId: undefined });
    expect(t.callModel).not.toHaveBeenCalled();
    expect(t.usage).toEqual([]);
    expect(t.conversations.size).toBe(0);
    expect(t.capEvents).toEqual(["paused"]);
    expect(t.notify).toHaveBeenCalledWith("super-2", expect.objectContaining({ title: "AI paused: the monthly cap is reached" }));
    // Still paused: no call, no second alert.
    expect(await runAiJob(ask("intake_chat"), t.deps)).toMatchObject({ paused: true, reason: "cap" });
    expect(t.callModel).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledTimes(2);
  });

  it("a call that reaches the cap records the pause; the next one is not made", async () => {
    const t = setup({ spend: usd(149.995), events: ["alert_50", "alert_80", "saver_on"] });
    expect(await runAiJob(ask("intake_chat"), t.deps)).toMatchObject({ ok: true });
    expect(t.capEvents).toEqual(["paused"]);
    expect(await runAiJob(ask("intake_chat"), t.deps)).toMatchObject({ paused: true, reason: "cap" });
    expect(t.callModel).toHaveBeenCalledTimes(1);
  });

  it("after the cap is raised, the first call records 'resumed' once", async () => {
    const t = setup({ spend: usd(150), events: ["alert_50", "alert_80", "saver_on", "paused"] });
    t.settings.monthly_cap_cents = 30_000;
    expect(await runAiJob(ask("background"), t.deps)).toMatchObject({ ok: true });
    await runAiJob(ask("background"), t.deps);
    expect(t.capEvents).toEqual(["resumed"]);
  });
});

describe("the limit per conversation", () => {
  it("when a conversation has cost $2.00 the AI stops in it, with no call", async () => {
    const t = setup();
    const first = await runAiJob(ask("assistant"), t.deps);
    if (!("ok" in first)) throw new Error("expected an answer");
    t.conversations.get(first.conversationId)!.cost_micro_usd = usd(2);
    expect(await runAiJob(ask("assistant", first.conversationId), t.deps))
      .toEqual({ paused: true, reason: "conversation_limit", conversationId: first.conversationId });
    expect(t.callModel).toHaveBeenCalledTimes(1);
    // A new conversation is not affected.
    expect(await runAiJob(ask("assistant"), t.deps)).toMatchObject({ ok: true });
  });
});

describe("retry, then the backup", () => {
  it("a timeout is retried once on the same model", async () => {
    const t = setup(undefined, { "gpt-6.2-sol": [new ModelCallError("timeout"), "ok"] });
    expect(await runAiJob(ask("assistant"), t.deps)).toMatchObject({ ok: true, modelId: "sol", isBackup: false });
    expect(t.calls.map((c) => c.apiModelId)).toEqual(["gpt-6.2-sol", "gpt-6.2-sol"]);
    expect(t.usage).toHaveLength(1);
  });

  it("two failures (rate limit, provider error) hand over to the backup, marked as the backup", async () => {
    const t = setup(undefined, { "gpt-6.2-sol": [new ModelCallError("rate_limit", 429), new ModelCallError("provider", 503)] });
    const answer = await runAiJob(ask("assistant"), t.deps);
    expect(answer).toMatchObject({ ok: true, modelId: "hydrogen", isBackup: true, text: "answer from gemini-4-hydrogen" });
    expect(t.calls.map((c) => [c.apiModelId, c.apiKey])).toEqual([
      ["gpt-6.2-sol", "sk-oai"], ["gpt-6.2-sol", "sk-oai"], ["gemini-4-hydrogen", "g-key"],
    ]);
    // Costed at the backup's prices; the conversation keeps its own model for later replies.
    expect(t.usage[0]).toMatchObject({ model_id: "hydrogen", is_backup: true, input_micro_usd: 1_500_000 });
    expect(t.conversations.get("conv-1")!.model_id).toBe("sol");
  });

  it("a refused request (bad key) is not retried: the backup answers straight away", async () => {
    const t = setup(undefined, { "gpt-6.2-sol": [new ModelCallError("rejected", 401)] });
    expect(await runAiJob(ask("assistant"), t.deps)).toMatchObject({ ok: true, isBackup: true });
    expect(t.calls.map((c) => c.apiModelId)).toEqual(["gpt-6.2-sol", "gemini-4-hydrogen"]);
  });

  it("a provider with no key goes straight to the backup", async () => {
    const t = setup();
    t.keys.openai = null;
    expect(await runAiJob(ask("assistant"), t.deps)).toMatchObject({ ok: true, modelId: "hydrogen", isBackup: true });
    expect(t.calls.map((c) => c.apiModelId)).toEqual(["gemini-4-hydrogen"]);
  });

  it("when the backup fails too, the caller gets 'unavailable' and no cost row is written", async () => {
    const fail = () => [new ModelCallError("provider"), new ModelCallError("provider")];
    const t = setup(undefined, { "gpt-6.2-sol": fail(), "gemini-4-hydrogen": fail() });
    expect(await runAiJob(ask("assistant"), t.deps)).toEqual({ paused: true, reason: "unavailable", conversationId: "conv-1" });
    expect(t.calls).toHaveLength(4);
    expect(t.usage).toEqual([]);
  });

  it("a database failure answers 'unavailable' instead of throwing", async () => {
    const t = setup();
    t.store.loadSettings = async () => { throw new Error("db down"); };
    expect(await runAiJob(ask("assistant"), t.deps)).toEqual({ paused: true, reason: "unavailable", conversationId: undefined });
  });
});

describe("when a visitor is waiting for the answer", () => {
  const live = () => ({ ...ask("intake_chat"), someoneWaits: true });

  it("a silent model is not asked again: the backup answers straight away", async () => {
    const t = setup(undefined, { "gemini-4-neon": [new ModelCallError("timeout"), "ok"] });
    expect(await runAiJob(live(), t.deps)).toMatchObject({ ok: true, modelId: "opus", isBackup: true });
    expect(t.calls.map((c) => c.apiModelId)).toEqual(["gemini-4-neon", "claude-opus-5-5"]);
  });

  it("the model and its backup together give up before the website does (75 seconds)", async () => {
    const t = setup(undefined, { "gemini-4-neon": [new ModelCallError("timeout")], "claude-opus-5-5": [new ModelCallError("timeout")] });
    expect(await runAiJob(live(), t.deps)).toMatchObject({ paused: true, reason: "unavailable" });
    expect(t.calls).toHaveLength(2);
    expect(t.calls.every((c) => c.firstWordsMs! <= 15_000)).toBe(true);
    expect(t.calls.reduce((sum, c) => sum + c.timeoutMs!, 0)).toBeLessThan(70_000);
  });

  it("asks for little thinking; other jobs only when they ask for it, and they keep the long time limits", async () => {
    const t = setup();
    await runAiJob(live(), t.deps);
    await runAiJob(ask("intake_chat"), t.deps);
    await runAiJob({ ...ask("session_brief"), thinkLittle: true }, t.deps);
    expect(t.calls.map((c) => !!c.thinkLittle)).toEqual([true, false, true]);
    expect(t.calls[2].firstWordsMs).toBeUndefined();
  });

  it("a quick failure is still retried once", async () => {
    const t = setup(undefined, { "gemini-4-neon": [new ModelCallError("provider", 503), "ok"] });
    expect(await runAiJob(live(), t.deps)).toMatchObject({ ok: true, modelId: "neon", isBackup: false });
  });

  it("a slow failure is not retried", async () => {
    const t = setup();
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    t.deps.callModel = async (req) => {
      t.calls.push(req);
      if (req.apiModelId !== "gemini-4-neon") return t.callModel(req);
      clock += 10_000;
      throw new ModelCallError("provider", 503);
    };
    expect(await runAiJob(live(), t.deps)).toMatchObject({ ok: true, modelId: "opus", isBackup: true });
    expect(t.calls.filter((c) => c.apiModelId === "gemini-4-neon")).toHaveLength(1);
    vi.mocked(Date.now).mockRestore();
  });
});

describe("the daily projection", () => {
  it("alerts once when the pace points past the cap", async () => {
    // $60 by Dec 12 noon (11.5 of 31 days) -> about $162 for the month.
    const t = setup({ spend: usd(60), events: ["alert_50"] });
    const first = await checkProjection(t.deps);
    expect(first.alerted).toBe(true);
    expect(first.projectedMicro).toBeGreaterThan(usd(150));
    expect(t.capEvents).toEqual(["projected_over"]);
    expect(t.notify).toHaveBeenCalledWith("super-1", expect.objectContaining({ title: "AI spending is on pace to pass the monthly cap" }));
    expect((await checkProjection(t.deps)).alerted).toBe(false);
    expect(t.notify).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when the pace is under the cap", async () => {
    const t = setup({ spend: usd(30) });
    expect(await checkProjection(t.deps)).toMatchObject({ alerted: false });
    expect(t.capEvents).toEqual([]);
  });
});

describe("modelsInUse", () => {
  it("lists the website chat's model first, then the other jobs' models, then the backups", () => {
    expect(modelsInUse([
      { job: "background", model_id: "haiku", backup_model_id: "luna" },
      { job: "assistant", model_id: null, backup_model_id: "hydrogen" },
      { job: "intake_chat", model_id: "neon", backup_model_id: "opus" },
    ])).toEqual(["neon", "haiku", "opus", "hydrogen", "luna"]);
  });
});

describe("the key test", () => {
  it("when no job uses the company, makes one tiny call on its cheapest model and logs it as key_test", async () => {
    const t = setup();
    const ok = await testProviderKey({ callModel: t.callModel, store: t.store, models: MODELS, inUse: [] }, "anthropic", "sk-new");
    expect(ok).toEqual({ ok: true, baseUrl: null });
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ provider: "anthropic", apiModelId: "claude-haiku-5-5", apiKey: "sk-new", maxOutputTokens: 16 });
    expect(t.usage[0]).toMatchObject({ job: "key_test", conversation_id: null, model_id: "haiku" });
  });

  it("tests the model the company's most important job uses, not the cheapest one", async () => {
    const t = setup();
    // The jobs' models in order of importance: the website chat's comes first.
    const inUse = ["neon", "opus", "sol", "hydrogen", "haiku"];
    expect(await testProviderKey({ callModel: t.callModel, store: t.store, models: MODELS, inUse }, "google", "g-new"))
      .toEqual({ ok: true, baseUrl: null });
    expect(t.calls.map((c) => c.apiModelId)).toEqual(["gemini-4-neon"]);
  });

  it("tries once more after no answer or a problem at the company", async () => {
    for (const kind of ["timeout", "provider"] as const) {
      const t = setup(undefined, { "gpt-6-luna": [new ModelCallError(kind), "ok"] });
      expect(await testProviderKey({ callModel: t.callModel, store: t.store, models: MODELS, inUse: [] }, "openai", "k"))
        .toMatchObject({ ok: true });
      expect(t.calls).toHaveLength(2);
      expect(t.usage).toHaveLength(1);
    }
  });

  it("gives up after two tries, and never repeats a refused key", async () => {
    const silent = setup(undefined, { "gpt-6-luna": [new ModelCallError("timeout"), new ModelCallError("timeout"), "ok"] });
    expect(await testProviderKey({ callModel: silent.callModel, store: silent.store, models: MODELS, inUse: [] }, "openai", "k"))
      .toEqual({ ok: false, reason: "no_answer" });
    expect(silent.calls).toHaveLength(2);
    const refused = setup(undefined, { "gpt-6-luna": [new ModelCallError("rejected", 401), "ok"] });
    expect(await testProviderKey({ callModel: refused.callModel, store: refused.store, models: MODELS, inUse: [] }, "openai", "k"))
      .toEqual({ ok: false, reason: "refused" });
    expect(refused.calls).toHaveLength(1);
  });

  it("says why when the call fails, and logs no cost", async () => {
    const t = setup(undefined, { "gpt-6-luna": [new ModelCallError("rejected", 401)] });
    expect(await testProviderKey({ callModel: t.callModel, store: t.store, models: MODELS, inUse: [] }, "openai", "bad"))
      .toEqual({ ok: false, reason: "refused" });
    expect(t.usage).toEqual([]);
  });

  it("an answer without tokens is not a success: a web page, or a company that gives no counts", async () => {
    const t = setup();
    for (const [text, reason] of [["", "not_found"], ["OK", "no_usage"]] as const) {
      const callModel = async () => ({ text, firstReplyMs: null, tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } });
      expect(await testProviderKey({ callModel, store: t.store, models: MODELS, inUse: [] }, "openai", "key")).toEqual({ ok: false, reason });
    }
    expect(t.usage).toEqual([]);
  });
});
