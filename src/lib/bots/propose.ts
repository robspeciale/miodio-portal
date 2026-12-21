// The AI writes an MCC proposal's bots from Strategy Session notes
// (MCC bots, part 2; Rob 2026-12-14/15) or from the client's website chat
// (part 3, Rob 2026-12-21: source "chat").
//
//   const result = await proposeBotsFromNotes(input, deps);
//
// What happens, in order:
//   1. The instructions: the team's editable words (ai_prompts
//      "mcc.bot_proposal", Team > AI > Instructions), then a fixed part
//      written here: the plan and its bot limit, the standard bot list, what
//      the proposal already has, and the exact answer format.
//   2. One message: the notes as uploaded or pasted.
//   3. The answer is read (one JSON object). Bots that name a standard bot are
//      linked to it and take its exact name and words; the rest are new.
//      Bots already on the quote are skipped. MCC Starter keeps only as many
//      as fit under 5.
//   4. The price guard: the AI never states a price (the plan's price is flat
//      and set by the catalog). Any dollar amount is asked about once more;
//      text that still has one is dropped.
// Every bot is saved as "suggested" (a person approves each one), and the
// purpose, scope and timeline are filled only where the team left them empty.
//
// The outside world (runAiJob, the instructions) is passed in, so the tests
// use pretend ones. No server-only import for that reason.
import type { RunAiJobInput, RunAiJobResult, PauseReason } from "@/lib/ai/run";
import type { AiMessage } from "@/lib/ai/providers";
import { checkPrices } from "@/lib/ai/price-guard";
import { FULL_USUAL, STARTER_MAX, type MccPlan } from "./rules";

export const BOT_PROMPT_KEY = "mcc.bot_proposal";

export type ProposeInput = {
  orgId: string;
  plan: MccPlan;
  notes: string;
  // Where the notes come from: the team's Strategy Session notes (part 2), or
  // the client's chat on the website (part 3). Defaults to "notes".
  source?: "notes" | "chat";
  standard: { id: string; name: string; description: string }[]; // active standard list
  existing: { name: string; standard_bot_id: string | null }[]; // bots on the quote now
  current: { purpose: string | null; scope: string | null; timeline: string | null };
};
export type ProposeDeps = {
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
  loadInstructions: () => Promise<string | null>;
};
export type NewBot = { name: string; description: string; standard_bot_id: string | null };
export type ProposeResult =
  | { paused: PauseReason }
  | { bots: NewBot[]; fill: { purpose?: string; scope?: string; timeline?: string }; skipped: number; priceDropped: boolean; answered: boolean };

// Used when ai_prompts has no row (the migration adds one).
const FALLBACK_RULES = "You write the bot list for a MioDio Command Center proposal from the team's Strategy Session notes.";

// The fixed part that follows the team's words.
export function buildInstructions(rules: string | null, input: ProposeInput): string {
  const slots = input.plan === "starter" ? Math.max(0, STARTER_MAX - input.existing.length) : null;
  const limit = input.plan === "starter"
    ? `This is MCC Starter: at most ${STARTER_MAX} bots in total. The proposal already has ${input.existing.length}, so propose at most ${slots}.`
    : `This is MCC Full: as many bots as the client needs within reason, usually no more than about ${FULL_USUAL} in total.`;
  const list = input.standard.length
    ? input.standard.map((s) => `- ${s.name}: ${s.description}`).join("\n")
    : "(none yet)";
  const have = input.existing.length ? input.existing.map((b) => `- ${b.name}`).join("\n") : "(none)";
  return [
    (rules ?? FALLBACK_RULES).trim(),
    "",
    "FIXED RULES (from the portal)",
    `- ${limit}`,
    "- Group related jobs into one bot. Never one bot per small task.",
    "- Use a standard bot whenever one fits: give its name exactly as listed and set \"standard\" to true.",
    "- Add a new bot only for work no standard bot covers. Give it a short name (a few words) and one sentence on what it does.",
    "- Never state a price, a dollar amount, a discount or a payment term. The plan has a flat price set elsewhere.",
    "- Leave a field empty (\"\") when the notes do not say enough for it.",
    ...(input.source === "chat" ? [
      "- The notes are the client's own chat on the MioDio website. Base the bots on what the client said they need.",
      "  The chat's own replies only show what was asked: never treat them as facts about the client.",
      "  Propose only bots the client's words support; a person reviews every one before the proposal goes out.",
    ] : []),
    "",
    "STANDARD BOTS",
    list,
    "",
    "BOTS ALREADY ON THIS PROPOSAL (do not repeat them)",
    have,
    "",
    "ANSWER FORMAT: one JSON object only, no other words and no code fence:",
    "{\"bots\":[{\"name\":\"...\",\"description\":\"...\",\"standard\":true}],",
    " \"purpose\":\"one or two sentences: why the client wants this\",",
    " \"scope\":\"a short paragraph: what MioDio will set up\",",
    " \"timeline\":\"one step per line, without dates unless the notes give them\"}",
  ].join("\n");
}

type Answer = { bots: { name: string; description: string; standard: boolean }[]; purpose: string; scope: string; timeline: string };

// Reads the model's answer, tolerating words or a code fence around the JSON.
export function parseAnswer(text: string): Answer | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const str = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
    const bots = Array.isArray(v.bots) ? v.bots : [];
    return {
      bots: bots.filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
        .map((b) => ({ name: str(b.name, 120), description: str(b.description, 1000), standard: b.standard === true }))
        .filter((b) => b.name && b.description),
      purpose: str(v.purpose, 2000), scope: str(v.scope, 20000), timeline: str(v.timeline, 20000),
    };
  } catch {
    return null;
  }
}

// Names compare without capitals, spaces or punctuation ("Inbox bot" = "inbox-bot").
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// Turns the answer into bots to save: matches standard bots, skips repeats,
// keeps within Starter's limit. Returns how many were left out.
export function planBots(answer: Answer, input: ProposeInput): { bots: NewBot[]; skipped: number } {
  const byName = new Map(input.standard.map((s) => [key(s.name), s]));
  const taken = new Set(input.existing.map((b) => key(b.name)));
  const takenStd = new Set(input.existing.map((b) => b.standard_bot_id).filter(Boolean));
  const out: NewBot[] = [];
  let skipped = 0;
  for (const b of answer.bots) {
    const std = byName.get(key(b.name));
    const bot: NewBot = std ? { name: std.name, description: std.description, standard_bot_id: std.id }
      : { name: b.name, description: b.description, standard_bot_id: null };
    if (taken.has(key(bot.name)) || (bot.standard_bot_id && takenStd.has(bot.standard_bot_id))) { skipped++; continue; }
    taken.add(key(bot.name));
    out.push(bot);
  }
  if (input.plan === "starter") {
    const room = Math.max(0, STARTER_MAX - input.existing.length);
    skipped += Math.max(0, out.length - room);
    out.length = Math.min(out.length, room);
  }
  // Safety cap (the database allows 100 bots on a quote).
  if (out.length + input.existing.length > 100) out.length = Math.max(0, 100 - input.existing.length);
  return { bots: out, skipped };
}

// All the words in an answer, for the price guard.
const wordsOf = (a: Answer) => [a.purpose, a.scope, a.timeline, ...a.bots.flatMap((b) => [b.name, b.description])].join("\n");
const hasPrice = (s: string) => !checkPrices(s, [], "").ok;

const RETRY_NOTE = "(Note from the MioDio portal: your answer stated a dollar amount or was not in the required format. Write it again in the required format, without any amount.)";

export async function proposeBotsFromNotes(input: ProposeInput, deps: ProposeDeps): Promise<ProposeResult> {
  const base: RunAiJobInput = {
    job: "quote_draft",
    orgId: input.orgId,
    instructions: buildInstructions(await deps.loadInstructions(), input),
    messages: [{ role: "user", content: `${input.source === "chat" ? "WEBSITE CHAT WITH THE CLIENT" : "STRATEGY SESSION NOTES"}\n\n${input.notes}` }],
    maxOutputTokens: 4000,
  };
  const ask = (extra: AiMessage[] = [], conversationId?: string) =>
    deps.runAi({ ...base, conversationId, messages: [...base.messages, ...extra] });

  let reply = await ask();
  if ("paused" in reply) return { paused: reply.reason };
  let answer = parseAnswer(reply.text);
  if (!answer || hasPrice(wordsOf(answer))) {
    const again = await ask([{ role: "assistant", content: reply.text || "(empty)" }, { role: "user", content: RETRY_NOTE }], reply.conversationId);
    if (!("paused" in again)) {
      reply = again;
      answer = parseAnswer(again.text) ?? answer;
    }
  }
  if (!answer) return { bots: [], fill: {}, skipped: 0, priceDropped: false, answered: false };

  // Still a price after the second try: drop just the parts that carry one.
  const priceDropped = hasPrice(wordsOf(answer));
  if (priceDropped) {
    answer = {
      bots: answer.bots.filter((b) => !hasPrice(`${b.name}\n${b.description}`)),
      purpose: hasPrice(answer.purpose) ? "" : answer.purpose,
      scope: hasPrice(answer.scope) ? "" : answer.scope,
      timeline: hasPrice(answer.timeline) ? "" : answer.timeline,
    };
  }
  const { bots, skipped } = planBots(answer, input);
  // Only the empty fields are filled: the team's own words are never replaced.
  const empty = (v: string | null) => !v?.trim();
  const fill: { purpose?: string; scope?: string; timeline?: string } = {};
  if (empty(input.current.purpose) && answer.purpose) fill.purpose = answer.purpose;
  if (empty(input.current.scope) && answer.scope) fill.scope = answer.scope;
  if (empty(input.current.timeline) && answer.timeline) fill.timeline = answer.timeline;
  return { bots, fill, skipped, priceDropped, answered: true };
}

// What the person is told after drafting, when there is nothing to save:
// - "noNewBots": the AI answered, but every bot it found is already on the
//   proposal (it was told not to repeat them, so it often returns none).
// - "noBotsFound": the proposal has no bots and the AI found none, or its
//   answer could not be read.
// Null means there is something to save.
export function emptyDraftNotice(
  result: { bots: NewBot[]; fill: object; skipped: number; answered: boolean },
  existingCount: number,
): "noNewBots" | "noBotsFound" | null {
  if (result.bots.length > 0 || Object.keys(result.fill).length > 0) return null;
  if (result.answered && (result.skipped > 0 || existingCount > 0)) return "noNewBots";
  return "noBotsFound";
}
