// Practice runs (Build spec flow 11 step 11): a superadmin chats with any
// model as a pretend visitor, or replays a saved set of visitor messages
// (public.ai_practice_sets) against it.
//
// How a practice run differs from the real thing:
//   * it goes through runAiJob like every AI call, with practiceModelId set:
//     the conversation is marked practice, uses the chosen model, counts
//     toward the monthly cap and the per-conversation limit, and is left out
//     of every result (src/lib/ai/results.ts);
//   * it belongs to no company, chat, thread or request, so it creates no
//     lead, booking, message or email, and no outcome hook reaches it;
//   * the job's real fixed instructions are used (the current Intake Chat
//     fit rules, the assistant's instructions, the new-work interview), so
//     the practice shows how the model would behave. The assistant gets no
//     client context: a practice run never reads a real client's data;
//   * the price guard still checks every reply. A reply naming a price
//     that is not listed is NOT replaced here: the superadmin sees it,
//     flagged, because finding that out is the point of practising. Nothing
//     from a practice run is ever shown to a client or saved as a draft.
// Who may run one: llm.manage only (checked by the action that calls this).
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chatInstructions, splitAnswer } from "../intake/format";
import { paceNote } from "../intake/pace";
import { interviewInstructions } from "../new-work/format";
import { realChatDeps } from "../intake/store";
import { realInterviewDeps } from "../new-work/store";
import { checkPrices } from "./price-guard";
import type { RunAiJobInput, RunAiJobResult, PauseReason } from "./run";
import type { AiJob } from "./jobs";

// The jobs that hold a conversation with a person, so can be practised.
export const PRACTICE_JOBS = ["intake_chat", "assistant", "new_work_interview"] as const;
export type PracticeJob = (typeof PRACTICE_JOBS)[number];
export const isPracticeJob = (v: unknown): v is PracticeJob =>
  typeof v === "string" && (PRACTICE_JOBS as readonly string[]).includes(v);

// At most this many visitor messages in one go (a saved set holds 1 to 10).
export const PRACTICE_MAX_MESSAGES = 10;

// One line of a practice transcript, as the screen shows it.
export type PracticeEntry =
  | { role: "visitor"; text: string }
  | { role: "model"; text: string; modelName: string; costMicro: number; firstReplyMs: number | null;
      isBackup: boolean; priceFlag: boolean };

export type PracticeResult = {
  conversationId: string | null;
  transcript: PracticeEntry[];
  paused: PauseReason | null;   // why the run stopped early, if it did
};

// The job's fixed instructions and the listed prices the price guard
// allows. Read with the server's secret-key client.
export type PracticeSetup = { instructions: string; allowedCents: number[] };

export async function loadPracticeSetup(job: PracticeJob, db: SupabaseClient): Promise<PracticeSetup | null> {
  if (job === "intake_chat") {
    const store = realChatDeps(db).store;
    const [rules, offers] = await Promise.all([store.loadPrompt("intake_chat.fit_rules"), store.loadOffers()]);
    if (!rules) return null;
    return { instructions: chatInstructions(rules.body, offers), allowedCents: offers.flatMap((o) => o.allowedCents) };
  }
  if (job === "new_work_interview") {
    const store = realInterviewDeps(db).store;
    const [rules, offers] = await Promise.all([store.loadPrompt("new_work.interview"), store.loadOffers()]);
    if (!rules) return null;
    return { instructions: interviewInstructions(rules.body, offers), allowedCents: offers.flatMap((o) => o.allowedCents) };
  }
  // The AI Assistant: its instructions only (no client context).
  const [prompt, offers] = await Promise.all([
    db.from("ai_prompts").select("body").eq("key", "assistant.instructions")
      .order("version", { ascending: false }).limit(1).maybeSingle(),
    db.from("offers").select("list_price_cents, founding_price_cents").eq("pricing", "listed").eq("active", true),
  ]);
  if (prompt.error || offers.error || !prompt.data) return null;
  const listed = (offers.data ?? []) as { list_price_cents: number | null; founding_price_cents: number | null }[];
  return {
    instructions: (prompt.data as { body: string }).body,
    allowedCents: listed.flatMap((r) => [r.list_price_cents, r.founding_price_cents]).filter((c): c is number => c !== null),
  };
}

// The words a person would see: the Intake Chat and the interview end each
// answer with a JSON block the portal reads; it is not shown.
function visibleText(job: AiJob, text: string): string {
  return job === "assistant" ? text.trim() : splitAnswer(text).reply;
}

// Sends the visitor's messages one by one, each with the whole
// conversation so far, and collects the replies. Stops at the first
// "paused" answer (the cap, the conversation's limit, or no model
// available) and says why. `history` is the transcript of an earlier turn
// of the same practice conversation, to continue it.
export async function runPractice(
  input: {
    job: PracticeJob;
    modelId: string;
    conversationId?: string;
    history: PracticeEntry[];
    messages: string[];
  },
  deps: { setup: PracticeSetup; runAi: (input: RunAiJobInput) => Promise<RunAiJobResult> },
): Promise<PracticeResult> {
  const transcript: PracticeEntry[] = [...input.history];
  let conversationId = input.conversationId ?? null;
  for (const message of input.messages.slice(0, PRACTICE_MAX_MESSAGES)) {
    transcript.push({ role: "visitor", text: message });
    // The Intake Chat's reminder about length, as in the real chat (chat.ts).
    const note = input.job === "intake_chat" ? paceNote(transcript.filter((e) => e.role === "visitor").length) : null;
    const result = await deps.runAi({
      job: input.job,
      practiceModelId: input.modelId,
      conversationId: conversationId ?? undefined,
      instructions: deps.setup.instructions,
      messages: [
        ...transcript.map((e) => ({ role: e.role === "visitor" ? "user" as const : "assistant" as const, content: e.text })),
        ...(note ? [{ role: "user" as const, content: note }] : []),
      ],
      maxOutputTokens: 2000, // as the real Intake Chat: 800 cut replies off
      // The Intake Chat's visitor waits, so it has short limits and little
      // thinking. The practice must show the same.
      someoneWaits: input.job === "intake_chat",
    });
    if ("paused" in result) {
      return { conversationId: result.conversationId ?? conversationId, transcript, paused: result.reason };
    }
    conversationId = result.conversationId;
    const text = visibleText(input.job, result.text);
    // Everything the pretend visitor typed: amounts in it may be repeated back.
    const typed = transcript.filter((e) => e.role === "visitor").map((e) => e.text).join("\n");
    transcript.push({
      role: "model", text, modelName: result.modelName, costMicro: result.costMicroUsd,
      firstReplyMs: result.firstReplyMs, isBackup: result.isBackup,
      priceFlag: !checkPrices(text, deps.setup.allowedCents, typed, { ownMath: input.job === "intake_chat" }).ok,
    });
  }
  return { conversationId, transcript, paused: null };
}
