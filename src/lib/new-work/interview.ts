// The new-work interview: one client answer in, the AI's next question and
// the updated draft scope out (Build spec flow 5 steps 1-2, flow 11 step 4).
//
//   await interviewTurn({ requestId, userId, message }, deps)
//
// What it does, in order:
//   1. Reads the request. Only its own client may answer, and only while it
//      is still being answered (anything else answers "not found", so a
//      guessed id learns nothing).
//   2. In form mode (the AI paused earlier) it just keeps the answer and
//      says "form" again.
//   3. Otherwise it asks the AI through runAiJob (job "new_work_interview",
//      one AI conversation per request), with the fixed instructions first
//      (the editable words from ai_prompts, the catalog without prices, the
//      answer format) and the interview after.
//   4. Reads the reply and its JSON scope, and runs the price guard: the
//      client never sees a price, so only an amount the client typed may
//      appear. A failed answer is asked for once more; if it fails again the
//      fixed QUOTED_PRICE_FALLBACK line is shown, the failing scope parts are
//      dropped, and an audit entry is written.
//   5. Saves the turn (both lines of the transcript, the merged scope, the
//      conversation id) in one step.
// When runAiJob answers "paused" (the monthly cap, this conversation's
// limit, or no model available) the request switches to the form: the
// client answers the same four questions as plain fields. Nobody sees an
// error.
//
// Everything outside comes in through `deps` (the real ones are in
// ./store.ts), so the tests can pass pretend ones: tests/new-work.test.ts.
import { QUOTED_PRICE_FALLBACK } from "../ai/price-guard";
import type { RunAiJobInput, RunAiJobResult } from "../ai/run";
import type { AiMessage } from "../ai/providers";
import {
  interviewInstructions, interviewPriceCheck, mergeScope, personTextOf, readInterview, safeScope, splitAnswer,
  type OfferInfo, type Scope, type TranscriptEntry,
} from "./format";

export const INTERVIEW_PROMPT_KEY = "new_work.interview";
// How much of the interview the model sees: plenty for four questions, and
// it keeps the cost per turn bounded.
const HISTORY = 40;

// The request, as this module needs it.
export type RequestRow = {
  id: string;
  org_id: string;
  requested_by: string | null;
  status: "interviewing" | "submitted" | "quoted";
  mode: "ai" | "form";
  transcript: TranscriptEntry[];
  scope: Scope;
  ai_conversation_id: string | null;
  quote_id: string | null;
  created_at: string;
};

// What one turn saves (public.new_work_save_turn).
export type TurnChanges = {
  entries?: TranscriptEntry[];
  scope?: Scope;
  mode?: "ai" | "form";
  conversation?: string;
};

export interface NewWorkStore {
  loadRequest(id: string): Promise<RequestRow | null>;
  loadOffers(): Promise<OfferInfo[]>;
  loadPrompt(key: string): Promise<{ version: number; body: string } | null>;
  saveTurn(requestId: string, userId: string, changes: TurnChanges): Promise<void>;
  audit(action: string, orgId: string, targetId: string, summary: string, details: Record<string, unknown>): Promise<void>;
}

export type InterviewDeps = {
  store: NewWorkStore;
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
  now?: () => Date;
};

export type TurnResult =
  | { notFound: true }
  | { mode: "form" }
  | { mode: "ai"; reply: string; scope: Scope; ready: boolean };

// The interview as model messages. Providers expect the first message to
// come from the person, so any opening lines are skipped.
export function toMessages(entries: TranscriptEntry[]): AiMessage[] {
  const recent = entries.slice(-HISTORY);
  const first = recent.findIndex((e) => e.role === "user");
  return first < 0 ? [] : recent.slice(first).map((e) => ({ role: e.role, content: e.text }));
}

// The note added for the one retry. It reads as the portal speaking.
const RETRY_NOTE = {
  price: "(Note from the MioDio portal, not from the client: your last reply or scope stated a dollar amount the client did not type. Write it again without any amount. The team prices every quote. Keep the same answer format.)",
  format: "(Note from the MioDio portal, not from the client: your last reply was empty. Write it again in the required answer format.)",
} as const;

export async function interviewTurn(
  // withoutAi: they have not agreed to the AI notice, so nothing they type
  // goes to the AI. They get the plain form instead.
  input: { requestId: string; userId: string; message: string; withoutAi?: boolean },
  deps: InterviewDeps,
): Promise<TurnResult> {
  const { store } = deps;
  const now = () => (deps.now ?? (() => new Date()))().toISOString();

  // 1. The client's own request, still being answered.
  const request = await store.loadRequest(input.requestId);
  if (!request || request.requested_by !== input.userId || request.status !== "interviewing") return { notFound: true };
  const said: TranscriptEntry = { role: "user", text: input.message, at: now() };

  // The form: keep the answer; the first answer also becomes the task, so
  // the form opens with the client's own words in it.
  const toForm = async (): Promise<TurnResult> => {
    await store.saveTurn(request.id, input.userId, {
      entries: [said], mode: "form",
      ...(request.scope.task ? {} : { scope: { ...request.scope, task: input.message.slice(0, 2000) } }),
    });
    return { mode: "form" };
  };

  // 2. Already on the form, no agreement to the AI, or no instructions to work from.
  if (request.mode === "form" || input.withoutAi) return toForm();
  const rules = await store.loadPrompt(INTERVIEW_PROMPT_KEY);
  if (!rules) return toForm();

  // 3. Ask the AI.
  const offers = await store.loadOffers();
  const transcript = [...request.transcript, said];
  const typed = personTextOf(transcript);
  const base: RunAiJobInput = {
    job: "new_work_interview",
    conversationId: request.ai_conversation_id ?? undefined,
    orgId: request.org_id,
    instructions: interviewInstructions(rules.body, offers),
    messages: toMessages(transcript),
    maxOutputTokens: 800,
  };
  const ask = (extra: AiMessage[] = [], conversationId?: string) =>
    deps.runAi({ ...base, conversationId: conversationId ?? base.conversationId, messages: [...base.messages, ...extra] });

  let answer = await ask();
  if ("paused" in answer) return toForm();
  let { reply, json } = splitAnswer(answer.text);
  let data = readInterview(json, offers);
  let check = interviewPriceCheck(reply, data.scope, typed);

  // 4. One more try for an empty reply or an amount that is not allowed.
  if (!reply || !check.ok) {
    const second = await ask(
      [{ role: "assistant", content: answer.text || "(empty)" }, { role: "user", content: reply ? RETRY_NOTE.price : RETRY_NOTE.format }],
      answer.conversationId,
    );
    if (!("paused" in second)) {
      const split = splitAnswer(second.text);
      if (split.reply) {
        answer = second;
        ({ reply, json } = split);
        data = readInterview(json, offers);
        check = interviewPriceCheck(reply, data.scope, typed);
      }
    }
    // Still nothing to show: the form takes over.
    if (!reply) return toForm();
    if (!check.ok) {
      // Twice over: the fixed line and only the scope parts that pass. The
      // log says how many amounts there were, never the words.
      reply = QUOTED_PRICE_FALLBACK;
      data = { ...data, scope: safeScope(data.scope, typed) };
      await store.audit("ai.price_fallback", request.org_id, request.id,
        "The new-work interview stated an amount the client did not type twice; the fixed line was shown instead",
        { job: "new_work_interview", amounts: check.offending.length });
    }
  }

  // 5. Save the turn.
  const scope = mergeScope(request.scope, data.scope);
  await store.saveTurn(request.id, input.userId, {
    entries: [said, { role: "assistant", text: reply, at: now() }],
    scope,
    conversation: answer.conversationId,
  });
  return { mode: "ai", reply, scope, ready: data.ready };
}
