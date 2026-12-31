// runAiJob(): the one door every AI feature goes through (Build spec, flow 11).
//
//   import { runAiJob } from "@/lib/ai/run";
//   const answer = await runAiJob({ job: "assistant", conversationId, orgId, instructions, messages });
//   if ("paused" in answer) { ...show the friendly fallback (handoff, scripted chat)... }
//   else { ...use answer.text... }
//
// What it does, in order:
//   1. Reads the settings and this month's running total (one row).
//   2. At 100% of the cap: records "paused" (once a month), alerts the
//      superadmins, and returns { paused: true, reason: "cap" }. No call.
//   3. Continues the conversation, or starts one (ai_conversations). When the
//      conversation has already cost the per-conversation limit, returns
//      { paused: true, reason: "conversation_limit" }. No call.
//   4. Picks the model: the one saved on the conversation, else (for a
//      practice run) the chosen model, else the saver from the saver point,
//      else a side of the job's running split test, else the job's model or
//      the fallback (src/lib/ai/picking.ts). The choice, with the split test
//      and side, is saved on the conversation, so it sticks.
//   5. Calls the model. A timeout, rate limit or provider error is retried
//      once; then the backup model answers, marked as the backup. When
//      someone is waiting (someoneWaits), a silent model is given up after 15
//      seconds and the backup is asked straight away.
//   6. Writes an ai_usage row with the tokens, time to first reply and the
//      cost at the model's prices now (src/lib/ai/cost.ts). A trigger adds it
//      to the month and the conversation.
//   7. Records any cap event now reached (alert points, saver on, paused),
//      each once a month, and alerts the superadmins by email and push.
//
// The fixed instructions lead every request, so providers can cache them.
// Nothing here throws for an AI problem: the caller gets either the answer
// or { paused: true, reason }, so nobody ever sees an error.
import "server-only";
import { randomUUID } from "node:crypto";
import { costMicroUsd, centsToMicro, type ModelPrices, type TokenCounts } from "./cost";
import { alertsSuperadmins, eventsDue, isPaused, isSaverOn, monthOf, projectMonth, projectedOver, type CapSettings } from "./cap";
import { pickModel, type Arm, type Assignment, type PickSettings, type RunningExperiment } from "./picking";
import { ModelCallError, type AiMessage, type CallModel, type ModelAnswer } from "./providers";
import { spendAlert } from "./alerts";
import { realAiDeps } from "./store";
import type { AiJob, AiProvider, UsageJob } from "./jobs";

// ---------------------------------------------------------------------
// What runAiJob needs from the outside world. The real ones are in
// ./store.ts; the tests pass pretend ones.
// ---------------------------------------------------------------------
export type ModelRow = ModelPrices & {
  id: string; provider: AiProvider; api_model_id: string; name: string; active: boolean;
  // The API address of a company added on the Providers page (else empty).
  base_url?: string | null;
};
export type SettingsRow = CapSettings & PickSettings & { conversation_limit_cents: number };
export type MonthRow = { cost_micro_usd: number; events: string[] };
export type ConversationRow = {
  id: string; job: AiJob; model_id: string; saver: boolean; cost_micro_usd: number;
  is_practice?: boolean;   // a practice run (left out of results)
};
export type UsageRow = TokenCounts & {
  job: UsageJob;
  conversation_id: string | null;
  model_id: string;
  first_reply_ms: number | null;
  is_backup: boolean;
  is_saver: boolean;
  is_practice: boolean;
  input_micro_usd: number;
  output_micro_usd: number;
  cached_micro_usd: number;
  cost_micro_usd: number;
};

export interface AiStore {
  loadSettings(): Promise<SettingsRow>;
  loadAssignment(job: AiJob): Promise<Assignment | null>;
  loadModel(id: string): Promise<ModelRow | null>;
  loadMonth(month: string): Promise<MonthRow | null>;
  loadConversation(id: string): Promise<ConversationRow | null>;
  // The split test running for this job, if any (public.ai_experiments).
  // Optional so a store without split tests (older test fakes) still works.
  loadExperiment?(job: AiJob): Promise<RunningExperiment | null>;
  // id: made by runAiJob before saving, so the split test can hash it.
  createConversation(row: {
    id: string; job: AiJob; model_id: string; saver: boolean; is_practice: boolean;
    experiment_id: string | null; arm: Arm | null;
    org_id: string | null; intake_session_id: string | null; thread_id: string | null;
  }): Promise<string>;
  insertUsage(row: UsageRow): Promise<void>;
  // True the first time this month (public.ai_record_cap_event).
  recordCapEvent(month: string, event: string, spendMicro: number, capCents: number, projectedMicro?: number): Promise<boolean>;
  alertRecipients(): Promise<string[]>;
  // The provider's opened key, or null when there is none (src/lib/ai/keys.ts).
  providerKey(provider: AiProvider): Promise<string | null>;
}

export type AiDeps = {
  store: AiStore;
  callModel: CallModel;
  // Sends one alert to one person (notify() from src/lib/notifications).
  notify: (userId: string, alert: { title: string; body: string; link: string }) => Promise<unknown>;
  now?: () => Date;
  // Makes the id of a new conversation (tests pass a fixed one).
  newId?: () => string;
};

// ---------------------------------------------------------------------
// The request and the two possible answers
// ---------------------------------------------------------------------
export type RunAiJobInput = {
  job: AiJob;
  conversationId?: string;          // continue this conversation (else a new one starts)
  orgId?: string | null;            // the client company it is for, if any
  intakeSessionId?: string | null;  // the site chat it belongs to, if any
  threadId?: string | null;         // the client thread it belongs to, if any
  instructions: string;             // the fixed instructions (they lead every request)
  messages: AiMessage[];
  maxOutputTokens?: number;
  timeoutMs?: number;
  // Someone is watching the screen for this answer (the website chat): use
  // the short limits in WAITING below instead of timeoutMs, and little
  // thinking.
  someoneWaits?: boolean;
  // Ask for little thinking without the short limits: for a background job
  // with a short answer (the session brief). See ModelRequest in providers.ts.
  thinkLittle?: boolean;
  // A practice run (src/lib/ai/practice.ts, superadmins only): the model the
  // superadmin chose. The conversation is marked practice: it counts toward
  // the cap and never toward results. Never set from a visitor's input.
  practiceModelId?: string;
};

// Why no answer came. The caller shows its friendly fallback for each:
//   cap                 the monthly cap is reached (the AI is paused)
//   conversation_limit  this conversation reached its cost limit
//   unavailable         the model and its backup both failed, or no key
export type PauseReason = "cap" | "conversation_limit" | "unavailable";

export type RunAiJobResult =
  | {
      ok: true;
      text: string;
      conversationId: string;
      modelId: string;
      modelName: string;
      isBackup: boolean;
      isSaver: boolean;
      tokens: TokenCounts;
      costMicroUsd: number;
      firstReplyMs: number | null;
    }
  | { paused: true; reason: PauseReason; conversationId?: string };

// ---------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------

// Records the events now due and alerts the superadmins for the ones that
// fired for the first time this month. Never throws.
async function recordEvents(deps: AiDeps, month: string, events: string[], spendMicro: number, capCents: number,
  projectedMicro?: number): Promise<string[]> {
  const fired: string[] = [];
  for (const event of events) {
    try {
      if (!(await deps.store.recordCapEvent(month, event, spendMicro, capCents, projectedMicro))) continue;
      fired.push(event);
      if (!alertsSuperadmins(event)) continue;
      const alert = spendAlert(event, { spendMicro, capCents, projectedMicro });
      for (const userId of await deps.store.alertRecipients()) {
        try {
          await deps.notify(userId, alert);
        } catch {
          console.error("ai alert failed", event);
        }
      }
    } catch {
      console.error("ai cap event failed", event);
    }
  }
  return fired;
}

// The limits for one call when someone is waiting for the answer. The
// website stops waiting after 75 seconds (miodio-llc, lib/ai-chat.ts), so the
// model and its backup together (2 x 30 seconds) must take less than that.
const WAITING = {
  firstWordsMs: 15_000,   // no sign of an answer by then: ask the backup
  timeoutMs: 30_000,      // the whole answer, from start to end
  thinkLittle: true,      // a shorter wait, and room left for the answer
};
// A failure this quick leaves time to ask the same model once more.
const QUICK_FAILURE_MS = 3_000;

// Calls one model, retrying once when the failure may pass (timeout, rate
// limit, provider error). When someone waits, only a quick failure is
// retried: a slow or silent model goes to the backup. Returns the answer, or
// null.
async function callWithRetry(deps: AiDeps, model: ModelRow, apiKey: string | null, input: RunAiJobInput): Promise<ModelAnswer | null> {
  if (!model.active) return null;
  if (!apiKey) return null;   // no key for this company: go straight to the backup
  const limits = input.someoneWaits ? WAITING : { timeoutMs: input.timeoutMs, thinkLittle: input.thinkLittle };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    try {
      return await deps.callModel({
        provider: model.provider, baseUrl: model.base_url, apiModelId: model.api_model_id, apiKey,
        instructions: input.instructions, messages: input.messages,
        maxOutputTokens: input.maxOutputTokens, ...limits,
      });
    } catch (error) {
      const kind = error instanceof ModelCallError ? error.kind : "provider";
      // Only the problem kind is logged: never the prompt, the reply or the key.
      console.error("ai call failed", model.api_model_id, kind, `attempt ${attempt}`);
      if (kind === "rejected") return null;   // the same request would be refused again
      if (input.someoneWaits && (kind === "timeout" || Date.now() - started > QUICK_FAILURE_MS)) return null;
    }
  }
  return null;
}

// The price snapshot and cost for one call, as an ai_usage row.
export function usageRow(job: UsageJob, conversationId: string | null, model: ModelRow, answer: ModelAnswer,
  flags: { isBackup: boolean; isSaver: boolean; isPractice?: boolean }): UsageRow {
  return {
    job, conversation_id: conversationId, model_id: model.id,
    ...answer.tokens,
    first_reply_ms: answer.firstReplyMs,
    is_backup: flags.isBackup, is_saver: flags.isSaver, is_practice: flags.isPractice ?? false,
    input_micro_usd: model.input_micro_usd, output_micro_usd: model.output_micro_usd,
    cached_micro_usd: model.cached_micro_usd,
    cost_micro_usd: costMicroUsd(answer.tokens, model),
  };
}

// deps: left out in the app (the real database, providers and alerts);
// the tests pass pretend ones. A database problem (or a server without its
// secret key) answers "unavailable" too, so the caller's fallback shows.
export async function runAiJob(input: RunAiJobInput, deps?: AiDeps): Promise<RunAiJobResult> {
  try {
    return await runSteps(input, deps ?? realAiDeps());
  } catch {
    console.error("ai job failed", input.job);
    return { paused: true, reason: "unavailable", conversationId: input.conversationId };
  }
}

async function runSteps(input: RunAiJobInput, deps: AiDeps): Promise<RunAiJobResult> {
  const { store } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const month = monthOf(now);

  const practice = !!input.practiceModelId;

  // 1. Settings and the month's running total: one row each. The rows that
  //    steps 3 and 4 need are fetched at the same time, because someone may
  //    be waiting for the answer. (A split test only matters to a new chat.)
  const [settings, monthRow, saved, assignment, running] = await Promise.all([
    store.loadSettings(),
    store.loadMonth(month),
    input.conversationId ? store.loadConversation(input.conversationId) : null,
    store.loadAssignment(input.job),
    !input.conversationId && !practice && store.loadExperiment ? store.loadExperiment(input.job) : null,
  ]);
  const spend = monthRow?.cost_micro_usd ?? 0;
  const fired = monthRow?.events ?? [];

  // 2. The cap. At 100% no call is made.
  if (isPaused(spend, settings)) {
    await recordEvents(deps, month, eventsDue(spend, settings, fired), spend, settings.monthly_cap_cents);
    return { paused: true, reason: "cap", conversationId: input.conversationId };
  }
  // Paused earlier this month and below the cap again (the cap was raised).
  if (fired.includes("paused") && !fired.includes("resumed")) {
    await recordEvents(deps, month, ["resumed"], spend, settings.monthly_cap_cents);
  }

  // 3. The conversation, and its own limit.
  if (input.conversationId && (!saved || saved.job !== input.job)) {
    // An unknown id, or one from another job: start nothing, answer nothing.
    return { paused: true, reason: "unavailable" };
  }
  // A practice conversation is continued only as practice, and a real one
  // never as practice, so results can never mix the two.
  if (saved && !!saved.is_practice !== practice) {
    return { paused: true, reason: "unavailable" };
  }
  if (saved && saved.cost_micro_usd >= centsToMicro(settings.conversation_limit_cents)) {
    return { paused: true, reason: "conversation_limit", conversationId: saved.id };
  }

  // 4. The model. A new conversation gets its id first, so a running split
  //    test can place it by hashing that id (src/lib/ai/picking.ts). Practice
  //    runs never join a split test.
  const saverOn = isSaverOn(spend, settings);
  const newId = saved ? undefined : (deps.newId ?? randomUUID)();
  const pick = pickModel({
    assignment,
    settings,
    saverOn,
    saved,
    conversationId: newId,
    experiment: saverOn ? null : running,
    practiceModelId: input.practiceModelId,
  });
  // A model and its company's key.
  const modelAndKey = async (id: string) => {
    const model = await store.loadModel(id);
    return { model, apiKey: model?.active ? await store.providerKey(model.provider) : null };
  };
  // The new conversation is saved while the model is looked up.
  const [conversationId, main] = await Promise.all([saved?.id ?? store.createConversation({
    id: newId!, job: input.job, model_id: pick.modelId, saver: pick.saver, is_practice: practice,
    experiment_id: pick.experimentId, arm: pick.arm,
    // A practice run belongs to no company, chat or thread: it creates no
    // lead, booking or email, and no outcome hook can reach it.
    org_id: practice ? null : input.orgId ?? null,
    intake_session_id: practice ? null : input.intakeSessionId ?? null,
    thread_id: practice ? null : input.threadId ?? null,
  }), modelAndKey(pick.modelId)]);

  // 5. The call: the main model (with one retry), then the backup.
  let { model } = main;
  let isBackup = false;
  let answer = model ? await callWithRetry(deps, model, main.apiKey, input) : null;
  if (!answer && pick.backupModelId) {
    const backup = await modelAndKey(pick.backupModelId);
    model = backup.model;
    isBackup = true;
    answer = model ? await callWithRetry(deps, model, backup.apiKey, input) : null;
  }
  if (!answer || !model) return { paused: true, reason: "unavailable", conversationId };

  // 6. The cost log. (The saver flag says the saver model answered: not
  //    when the backup stood in for it.)
  const row = usageRow(input.job, conversationId, model, answer, {
    isBackup, isSaver: pick.saver && !isBackup, isPractice: practice,
  });
  try {
    await store.insertUsage(row);
  } catch {
    // The answer stands; the missing row is logged so the gap can be found.
    console.error("ai usage row failed", input.job);
  }

  // 7. Cap events reached by this call.
  const after = spend + row.cost_micro_usd;
  await recordEvents(deps, month, eventsDue(after, settings, fired), after, settings.monthly_cap_cents);

  return {
    ok: true, text: answer.text, conversationId, modelId: model.id, modelName: model.name,
    isBackup, isSaver: row.is_saver, tokens: answer.tokens, costMicroUsd: row.cost_micro_usd,
    firstReplyMs: answer.firstReplyMs,
  };
}

// ---------------------------------------------------------------------
// The daily projection (GET /api/jobs/ai-projection)
// ---------------------------------------------------------------------

// Projects the month's total from the pace so far and, when it points past
// the cap, records "projected_over" and alerts the superadmins, once a
// month. Returns the projection in micro-dollars and whether it alerted.
export async function checkProjection(deps: AiDeps = realAiDeps()): Promise<{ projectedMicro: number; alerted: boolean }> {
  const now = (deps.now ?? (() => new Date()))();
  const month = monthOf(now);
  const [settings, monthRow] = await Promise.all([deps.store.loadSettings(), deps.store.loadMonth(month)]);
  const spend = monthRow?.cost_micro_usd ?? 0;
  const projectedMicro = projectMonth(spend, now);
  if (!projectedOver(spend, settings, now) || (monthRow?.events ?? []).includes("projected_over")) {
    return { projectedMicro, alerted: false };
  }
  const fired = await recordEvents(deps, month, ["projected_over"], spend, settings.monthly_cap_cents, projectedMicro);
  return { projectedMicro, alerted: fired.length > 0 };
}

// ---------------------------------------------------------------------
// The key test: one tiny real call before a new key is saved
// ---------------------------------------------------------------------

// Uses the model the company's most important job runs on, so the test shows
// that the model people really get is working. When no job uses the company,
// it uses its cheapest active model (by output price). No answer, or a
// problem at the company, is tried once more. The call is logged in the cost log as "key_test", with no conversation. It is not
// held back by the cap: a key must be testable to set the AI up at all.
//
// When it fails, the reason tells the superadmin where to look:
//   refused    the company did not accept the key
//   not_found  the company did not accept the request: a wrong model id or
//              address, or it does not take OpenAI's format
//   busy       too many requests, or no credit left on the account
//   no_answer  no answer in time, or the company had a problem
//   no_usage   it answered but did not say how many tokens it used, so the
//              portal could not keep track of the spending
export type KeyTestFailure = "refused" | "not_found" | "busy" | "no_answer" | "no_usage";
export type KeyTest = { ok: true; baseUrl: string | null } | { ok: false; reason: KeyTestFailure };

function failureOf(error: unknown): KeyTestFailure {
  if (!(error instanceof ModelCallError)) return "no_answer";
  if (error.status === 401 || error.status === 403) return "refused";
  if (error.status === 402 || error.kind === "rate_limit") return "busy";
  return error.kind === "rejected" ? "not_found" : "no_answer";
}

export async function testProviderKey(
  deps: Pick<AiDeps, "callModel"> & { store: Pick<AiStore, "insertUsage">; models: ModelRow[];
    // The ids of the models the jobs use, the most important first.
    inUse: string[] },
  provider: AiProvider,
  apiKey: string,
): Promise<KeyTest> {
  const candidates = deps.models
    .filter((m) => m.provider === provider && m.active)
    .sort((a, b) => a.output_micro_usd - b.output_micro_usd);
  const usedId = deps.inUse.find((id) => candidates.some((m) => m.id === id));
  const model = candidates.find((m) => m.id === usedId) ?? candidates[0];
  if (!model) return { ok: false, reason: "not_found" };
  const first = await tryKey(deps, model, apiKey);
  return !first.ok && first.reason === "no_answer" ? tryKey(deps, model, apiKey) : first;
}

// One test call with the key.
async function tryKey(
  deps: Pick<AiDeps, "callModel"> & { store: Pick<AiStore, "insertUsage"> },
  model: ModelRow,
  apiKey: string,
): Promise<KeyTest> {
  try {
    const answer = await deps.callModel({
      provider: model.provider, baseUrl: model.base_url, apiModelId: model.api_model_id, apiKey,
      instructions: "This is a connection test. Reply with the single word OK.",
      messages: [{ role: "user", content: "Test" }],
      maxOutputTokens: 16, timeoutMs: 30_000,
    });
    const { inputTokens, cachedInputTokens, outputTokens } = answer.tokens;
    if (inputTokens + cachedInputTokens + outputTokens === 0) {
      // No tokens and no words: that was not an AI's answer (for example a
      // web page at a wrong address). Words without tokens: no usage given.
      return { ok: false, reason: answer.text ? "no_usage" : "not_found" };
    }
    try {
      await deps.store.insertUsage(usageRow("key_test", null, model, answer, { isBackup: false, isSaver: false }));
    } catch {
      console.error("ai usage row failed", "key_test");
    }
    return { ok: true, baseUrl: model.base_url ?? null };
  } catch (error) {
    console.error("ai key test failed", model.api_model_id, error instanceof ModelCallError ? error.kind : "error");
    return { ok: false, reason: failureOf(error) };
  }
}
