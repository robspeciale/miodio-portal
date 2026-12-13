// AI draft translations (the AI job "translation").
//
// The team asks for a draft from Team > Content > Translations; nothing the
// AI writes is shown to clients until a person approves it. Every call goes
// through runAiJob (it picks the model, Haiku 5.5 with backup GPT-6 Luna by
// default, checks the monthly cap and logs the cost).
//
// What is sent: the editable instructions (ai_prompts
// "translation.instructions", newest version), then a fixed part written
// here (the target language and the exact answer format), then one JSON
// object of English texts by key. The answer must be one JSON object with
// the same keys.
//
// Every translated text is then checked:
//   1. it kept the English placeholders, plurals, selects and tags
//      (./icu.ts);
//   2. it passes the price guard (src/lib/ai/price-guard.ts): no dollar
//      amount that is not already in the English.
// Texts that fail are asked for once more, alone. A text that still fails
// is left out of the draft (the team translates it by hand); a price
// failure is also written to the audit log, as the price-guard rule asks.
//
// The outside world (runAiJob, the instructions, the audit log) is passed
// in, so the tests run with pretend ones. No server-only import for that
// reason; the real deps are built in ./actions.ts.
import type { RunAiJobInput, RunAiJobResult, PauseReason } from "@/lib/ai/run";
import { checkPrices } from "@/lib/ai/price-guard";
import type { TranslatedLocale } from "@/i18n/locales";
import { checkTranslation } from "./icu";

export type TranslateDeps = {
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
  // The newest "translation.instructions" body, or null when there is none.
  loadInstructions: () => Promise<string | null>;
  // Records that a translated text stated a price the English did not.
  auditPriceFail: (key: string) => Promise<void>;
};

// The target language as the model should read it.
const LANGUAGE_NAMES: Record<TranslatedLocale, string> = {
  es: "Spanish (es), neutral Latin American Spanish",
};

// Used when ai_prompts has no instructions (it always should).
const FALLBACK_INSTRUCTIONS =
  "Translate the MioDio client portal texts. Keep every {placeholder}, plural and tag exactly as in the English.";

// The fixed part after the editable instructions.
export function buildInstructions(base: string | null, locale: TranslatedLocale): string {
  return [
    (base ?? FALLBACK_INSTRUCTIONS).trim(),
    "",
    `Target language: ${LANGUAGE_NAMES[locale]}.`,
    "The message holds one JSON object: each key names a text, each value is the English text.",
    "Answer with ONE JSON object only, no other words and no code fence: the same keys, each with its translation as a string.",
  ].join("\n");
}

// Reads the model's answer: one JSON object of strings. Tolerates a code
// fence or words around it (models sometimes add them). Null when unreadable.
export function parseAnswer(text: string): Record<string, string> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return null;
  }
}

export type SourceItem = { key: string; english: string };
export type RejectReason = "missing" | "placeholders" | "price";
export type TranslateResult = {
  drafts: { key: string; text: string }[];
  rejected: { key: string; reason: RejectReason }[];
  // Set when the AI did not answer (cap reached, provider down): nothing drafted.
  paused?: PauseReason;
};

// Why one translated text cannot be used, or null when it can.
// plainText: help pages are Markdown, not ICU messages, so only the price
// check applies to them.
function problemOf(item: SourceItem, text: string | undefined, plainText: boolean): RejectReason | null {
  if (!text || !text.trim()) return "missing";
  if (!plainText && !checkTranslation(item.english, text).ok) return "placeholders";
  if (!checkPrices(text, [], item.english).ok) return "price";
  return null;
}

// One AI call for these items. Returns the answer object, or the pause reason.
async function ask(deps: TranslateDeps, instructions: string, items: SourceItem[]):
  Promise<{ paused: PauseReason } | { values: Record<string, string> }> {
  const payload = Object.fromEntries(items.map((i) => [i.key, i.english]));
  const answer = await deps.runAi({
    job: "translation",
    instructions,
    messages: [{ role: "user", content: JSON.stringify(payload, null, 1) }],
    // Room for the translations: Spanish runs about a third longer than English.
    maxOutputTokens: 16_000,
    timeoutMs: 120_000,
  });
  if ("paused" in answer) return { paused: answer.reason };
  return { values: parseAnswer(answer.text) ?? {} };
}

// Translates a batch of texts. plainText: true for help pages (Markdown).
export async function translateItems(deps: TranslateDeps, locale: TranslatedLocale, items: SourceItem[],
  { plainText = false }: { plainText?: boolean } = {}): Promise<TranslateResult> {
  const result: TranslateResult = { drafts: [], rejected: [] };
  if (items.length === 0) return result;
  const instructions = buildInstructions(await deps.loadInstructions(), locale);

  const first = await ask(deps, instructions, items);
  if ("paused" in first) return { ...result, paused: first.paused };

  // First pass: keep the good ones, collect the rest.
  const retry: SourceItem[] = [];
  for (const item of items) {
    const text = first.values[item.key];
    if (problemOf(item, text, plainText)) retry.push(item);
    else result.drafts.push({ key: item.key, text: text.trim() });
  }

  // Second (and last) try for the failures, alone this time.
  if (retry.length) {
    const second = await ask(deps, instructions, retry);
    const values: Record<string, string> = "values" in second ? second.values : {};
    for (const item of retry) {
      const text = values[item.key];
      const problem = problemOf(item, text, plainText);
      if (!problem) {
        result.drafts.push({ key: item.key, text: text.trim() });
        continue;
      }
      result.rejected.push({ key: item.key, reason: problem });
      if (problem === "price") await deps.auditPriceFail(item.key);
    }
  }
  return result;
}
