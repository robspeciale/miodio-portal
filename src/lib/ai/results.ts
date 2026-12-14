// The math behind the AI results screen and split tests, as plain functions
// with no database or network (tests/ai-results.test.ts).
//
// What it works out (Build spec, flow 11 steps 9 to 11; plan "AI costs and
// results"):
//   * per job and model: conversations, cost, cost per conversation, the
//     average time to the first reply, how often each outcome happened, and
//     what each successful outcome cost in AI ("cost per booked session");
//   * practice runs are counted apart: their cost is shown, but they never
//     count toward any result;
//   * for a split test: the chance that model B beats model A on the test's
//     outcome, from a Beta(1,1) prior updated with each side's results and
//     sampled many times. A leader is named only at 95%; below that the
//     screen says "too early to call". Nothing switches by itself.
// No server-only import: the numbers are plain data the pages show.
import type { AiJob } from "./jobs";

// Every outcome a conversation can have (ai_conversations.outcome).
export const OUTCOMES = [
  "left_early", "finished", "session_booked", "session_paid",
  "answered", "handed_off", "sent", "sent_after_edits", "discarded",
] as const;
export type Outcome = (typeof OUTCOMES)[number];
const isOutcome = (v: unknown): v is Outcome => typeof v === "string" && (OUTCOMES as readonly string[]).includes(v);

// The outcomes each job can reach, in the order the screen shows them.
// Session briefs, background jobs and translations have none: only cost and speed.
export const JOB_OUTCOMES: Record<AiJob, readonly Outcome[]> = {
  intake_chat: ["left_early", "finished", "session_booked", "session_paid"],
  session_brief: [],
  assistant: ["answered", "handed_off"],
  new_work_interview: ["sent"],
  quote_draft: ["sent", "sent_after_edits", "discarded"],
  background: [],
  translation: [],
};

// What a job is judged on (a "goal"), and which outcomes count as reaching
// it. A booked Strategy Session counts once it is paid too.
export const GOALS = {
  session_booked: ["session_booked", "session_paid"],
  session_paid: ["session_paid"],
  answered: ["answered"],
  sent: ["sent"],
} as const satisfies Record<string, readonly Outcome[]>;
export type Goal = keyof typeof GOALS;

// The goals a job may be judged on; the first is the one the results table
// shows "cost per ..." for. The same lists as the check on
// public.ai_experiments.outcome. For quote drafts "sent" means sent as the
// AI wrote it (the plan's "sent with light edits" cannot be measured, so the
// screen shows "sent after edits" beside it).
export const JOB_GOALS: Partial<Record<AiJob, readonly Goal[]>> = {
  intake_chat: ["session_booked", "session_paid"],
  assistant: ["answered"],
  new_work_interview: ["sent"],
  quote_draft: ["sent"],
};
export const SPLIT_JOBS = Object.keys(JOB_GOALS) as AiJob[];
export const isGoalFor = (job: AiJob, goal: unknown): goal is Goal =>
  typeof goal === "string" && (JOB_GOALS[job] ?? []).includes(goal as Goal);

// One row of public.ai_results (numbers already turned from text).
export type ResultRow = {
  job: AiJob;
  model_id: string;
  is_practice: boolean;
  experiment_id: string | null;
  arm: "a" | "b" | null;
  outcome: string | null;
  conversations: number;
  cost_micro_usd: number;
  timed: number;              // conversations with a first-reply time
  first_reply_ms: number | null;
};

// The totals for one model on one job (or one side of a split test).
export type Totals = {
  conversations: number;
  costMicro: number;
  outcomes: Partial<Record<Outcome, number>>;
  timed: number;
  firstReplyMs: number | null;   // average over the timed conversations
};
export type ModelResult = Totals & { job: AiJob; modelId: string };

const emptyTotals = (): Totals => ({ conversations: 0, costMicro: 0, outcomes: {}, timed: 0, firstReplyMs: null });

// Adds one result row to running totals. The first-reply average is
// weighted by how many conversations each row's average covers.
function add(t: Totals, r: ResultRow): void {
  t.conversations += r.conversations;
  t.costMicro += r.cost_micro_usd;
  if (isOutcome(r.outcome)) t.outcomes[r.outcome] = (t.outcomes[r.outcome] ?? 0) + r.conversations;
  if (r.timed > 0 && r.first_reply_ms !== null) {
    const before = (t.firstReplyMs ?? 0) * t.timed;
    t.timed += r.timed;
    // Kept unrounded while adding up; finish() rounds it once at the end.
    t.firstReplyMs = (before + r.first_reply_ms * r.timed) / t.timed;
  }
}

// Rounds the first-reply average to whole milliseconds.
function finish<T extends Totals>(t: T): T {
  return { ...t, firstReplyMs: t.firstReplyMs === null ? null : Math.round(t.firstReplyMs) };
}

// Folds the database's groups into one line per job and model. Practice
// conversations are left out of every result; their count and cost come
// back apart, so the screen can say what practice cost.
export function foldResults(rows: ResultRow[]): {
  models: ModelResult[];
  practice: { conversations: number; costMicro: number };
} {
  const byKey = new Map<string, ModelResult>();
  const practice = { conversations: 0, costMicro: 0 };
  for (const r of rows) {
    if (r.is_practice) {
      practice.conversations += r.conversations;
      practice.costMicro += r.cost_micro_usd;
      continue;
    }
    const key = `${r.job}|${r.model_id}`;
    let m = byKey.get(key);
    if (!m) {
      m = { job: r.job, modelId: r.model_id, ...emptyTotals() };
      byKey.set(key, m);
    }
    add(m, r);
  }
  // Busiest model first within each job.
  const models = [...byKey.values()].map(finish).sort((a, b) => a.job.localeCompare(b.job) || b.conversations - a.conversations);
  return { models, practice };
}

// The two sides of one split test (rows from ai_results with p_experiment).
// Practice runs never join a test, but they are skipped here as well.
export function foldArms(rows: ResultRow[], experimentId: string): { a: Totals; b: Totals } {
  const out = { a: emptyTotals(), b: emptyTotals() };
  for (const r of rows) {
    if (r.is_practice || r.experiment_id !== experimentId || !r.arm) continue;
    add(out[r.arm], r);
  }
  return { a: finish(out.a), b: finish(out.b) };
}

// How many conversations reached a goal.
export function goalCount(t: Totals, goal: Goal): number {
  return GOALS[goal].reduce((sum, o) => sum + (t.outcomes[o] ?? 0), 0);
}

// A share from 0 to 1, or null when there is nothing to divide by.
export const rate = (n: number, total: number): number | null => (total > 0 ? n / total : null);

// What each one cost, in micro-dollars, or null when there were none.
export const costPer = (costMicro: number, n: number): number | null => (n > 0 ? Math.round(costMicro / n) : null);

// ---------------------------------------------------------------------
// Split test verdict: the chance B beats A
// ---------------------------------------------------------------------

// A small seeded random number source (mulberry32), so the same results
// always give the same chance on screen and in the tests.
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A draw from a Gamma(shape, 1) distribution (Marsaglia and Tsang's method;
// shapes below 1 use the usual boost). Needs normal draws: Box-Muller.
function gamma(shape: number, random: () => number): number {
  if (shape < 1) return gamma(shape + 1, random) * Math.pow(random() || Number.MIN_VALUE, 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      const u1 = random() || Number.MIN_VALUE;
      x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * random());
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = random();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

// A draw from Beta(a, b), made from two Gamma draws.
function beta(a: number, b: number, random: () => number): number {
  const x = gamma(a, random);
  const y = gamma(b, random);
  return x / (x + y);
}

export type Verdict = { probBBeatsA: number; leader: "a" | "b" | null };

// The chance that B's true success rate is higher than A's. Each side's
// rate is Beta(1 + successes, 1 + failures) (a Beta(1,1), "anything is
// equally likely", prior updated with its results). We draw both many
// times and count how often B's draw is higher. A leader is named only when
// that chance is at least 95% (B) or at most 5% (A).
export function compareArms(
  a: { successes: number; total: number },
  b: { successes: number; total: number },
  options: { draws?: number; seed?: number } = {},
): Verdict {
  const draws = options.draws ?? 20_000;
  const random = seeded(options.seed ?? 20261213);
  let bWins = 0;
  for (let i = 0; i < draws; i++) {
    const ra = beta(1 + a.successes, 1 + a.total - a.successes, random);
    const rb = beta(1 + b.successes, 1 + b.total - b.successes, random);
    if (rb > ra) bWins++;
  }
  const probBBeatsA = bWins / draws;
  const leader = probBBeatsA >= 0.95 ? "b" : probBBeatsA <= 0.05 ? "a" : null;
  return { probBBeatsA, leader };
}

// Turns raw ai_results rows (bigints arrive as text) into ResultRow.
export function toResultRows(raw: Record<string, unknown>[] | null): ResultRow[] {
  return (raw ?? []).map((r) => ({
    job: r.job as AiJob,
    model_id: String(r.model_id),
    is_practice: r.is_practice === true,
    experiment_id: r.experiment_id ? String(r.experiment_id) : null,
    arm: r.arm === "a" || r.arm === "b" ? r.arm : null,
    outcome: typeof r.outcome === "string" ? r.outcome : null,
    conversations: Number(r.conversations),
    cost_micro_usd: Number(r.cost_micro_usd),
    timed: Number(r.timed),
    first_reply_ms: r.first_reply_ms === null || r.first_reply_ms === undefined ? null : Number(r.first_reply_ms),
  }));
}
