// The AI Assistant's answer to one client message (Build spec, flow 4).
//
//   await answerInThread({ threadId, messageId, orgId, access }, deps)
//
// Runs AFTER the client's message is saved and the page has answered (see
// src/lib/assistant/schedule.ts), so the client never waits for the AI.
// What it does, in order:
//   1. Reads the thread. Stops when it is gone, belongs to another company,
//      or the assistant is switched off there.
//   2. Reads the conversation so far (never the team's internal notes) and
//      the context for THE THREAD'S OWN COMPANY: projects, milestones, open
//      approvals, invoices (src/lib/assistant/store.ts). The company id is
//      the thread row's, never something the client typed. Plus the few
//      published help center pages (client or public, in the client's
//      language) that best match the client's latest message.
//   3. Asks the model through runAiJob (job "assistant", one AI
//      conversation per thread). When runAiJob says the AI is paused (the
//      monthly cap, this conversation's cost limit, or no model available),
//      the assistant hands off.
//   4. When the model ends with [[HANDOFF:reason]], the assistant hands off.
//   5. The price guard (src/lib/ai/price-guard.ts): every dollar amount must
//      be a listed price, an amount on the client's own invoices, or one the
//      client typed. On a fail the model is asked once more; on a second fail
//      the fixed QUOTED_PRICE_FALLBACK line is posted instead, an audit entry
//      is written, and a person is asked to follow up (reason "price").
//   6. Posts the reply as an "assistant" message with its "What I used" list
//      (messages.ai_sources), unless the team switched the assistant off
//      meanwhile.
//
// A handoff: adds an ai_handoffs row with a short summary for the team,
// posts a "system" message telling the client a person will reply, switches
// the assistant off in the thread (so it does not answer again before a
// person has), marks the AI conversation "handed_off", and alerts the
// thread's assigned team member (or else the company's assigned managers).
//
// The assistant only reads the client's data. The only rows it writes are
// its own messages, handoffs, the switch in its own thread, and the audit
// entry. Nothing here throws: any failure is logged as a short code.
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { SAY_YOU_ARE_AI } from "../ai/honesty";
import { checkPrices, QUOTED_PRICE_FALLBACK } from "../ai/price-guard";
import type { RunAiJobInput, RunAiJobResult } from "../ai/run";
import type { AiMessage } from "../ai/providers";
import type { Kind } from "../notifications/routing";
import type { Payload } from "../notifications/notify";
import { contextText, invoiceCents, sourcesOf, type AiSource, type AssistantContext, type ContextHelp } from "./context";

const t = createTranslator({ locale: "en", messages, namespace: "assistant.server" });

// What the client who wrote may see (checked with their own sign-in before
// the work starts). A section they may not see is never read.
export type Access = { projects: boolean; approvals: boolean; invoices: boolean };

export type HandoffReason =
  | "asked_for_person" | "unsure" | "price" | "scope" | "billing" | "complaint"
  | "cap" | "conversation_limit" | "unavailable";
// The reasons the model itself may give in its marker.
const MODEL_REASONS: readonly HandoffReason[] = ["asked_for_person", "unsure", "price", "scope", "billing", "complaint"];

export type ThreadRow = { id: string; org_id: string; assistant_on: boolean; assignee_id: string | null };
export type HistoryMessage = { kind: "client" | "staff" | "assistant" | "system"; body: string; is_internal_note: boolean };

// What answerInThread needs from the outside world. The real ones are in
// ./store.ts; the tests pass pretend ones.
export interface AssistantStore {
  loadThread(threadId: string): Promise<ThreadRow | null>;
  // The newest messages of the thread, oldest first, WITHOUT internal notes
  // and without what clients wrote before they agreed to the AI notice.
  loadHistory(threadId: string): Promise<HistoryMessage[]>;
  loadContext(orgId: string, access: Access): Promise<AssistantContext>;
  // The published help pages (audience client or public, in this language)
  // that best match the words, best first, at most a few.
  searchHelp(words: string, language: string): Promise<ContextHelp[]>;
  // The newest version of ai_prompts "assistant.instructions".
  loadInstructions(): Promise<string>;
  // Every listed catalog price in force (list and founding), in cents.
  listedPriceCents(): Promise<number[]>;
  // The thread's AI conversation, if one was started before.
  findConversation(threadId: string): Promise<string | null>;
  postMessage(row: {
    org_id: string; thread_id: string; kind: "assistant" | "system"; body: string; ai_sources?: AiSource[];
  }): Promise<void>;
  addHandoff(row: {
    org_id: string; thread_id: string; message_id: string | null; reason: HandoffReason; summary: string;
  }): Promise<void>;
  pauseAssistant(threadId: string): Promise<void>;
  markHandedOff(conversationId: string): Promise<void>;
  audit(action: string, orgId: string, table: string, target: string, summary: string, details: Record<string, unknown>): Promise<void>;
  // Who is alerted about a handoff: the thread's assignee, else the
  // company's assigned managers.
  handoffRecipients(orgId: string, assigneeId: string | null): Promise<string[]>;
}

export type AssistantDeps = {
  store: AssistantStore;
  runAiJob: (input: RunAiJobInput) => Promise<RunAiJobResult>;
  notify: (userId: string, kind: Kind, payload: Payload) => Promise<unknown>;
};

export type AnswerInput = {
  threadId: string;
  messageId: string | null; // the client's message being answered
  orgId: string;            // the company of the thread, as the server read it
  access: Access;
  language?: string;        // the writer's portal language ("en" when absent)
};

// What happened, for the tests and the log.
export type AnswerOutcome = "skipped" | "answered" | "handed_off" | "fallback" | "dropped";

// How many earlier messages the model sees, and the longest reply kept.
const HISTORY = 30;
const MAX_BODY = 20000;

// Finds the handoff marker. Returns null when there is none.
// "[[HANDOFF:price]] The client asks ..." -> { reason: "price", summary: "The client asks ..." }
export function parseHandoff(text: string): { reason: HandoffReason; summary: string } | null {
  const m = /\[\[\s*HANDOFF\s*:\s*([a-z_]+)\s*\]\]/i.exec(text);
  if (!m) return null;
  const said = m[1].toLowerCase() as HandoffReason;
  // An unknown reason counts as "unsure".
  const reason = MODEL_REASONS.includes(said) ? said : "unsure";
  // The note for the team is whatever follows the marker.
  const summary = text.slice(m.index + m[0].length).trim().slice(0, 1000);
  return { reason, summary };
}

// The conversation as the model sees it. The client's words are "user";
// the assistant's own replies are "assistant"; a visible team reply is
// passed as a user turn, labeled, so the model knows a person answered.
// System notices and internal notes are left out (notes are never even
// read; this filter is a second fence).
export function toModelMessages(history: HistoryMessage[]): AiMessage[] {
  const out: AiMessage[] = [];
  for (const m of history) {
    if (m.is_internal_note || m.kind === "system") continue;
    if (m.kind === "assistant") out.push({ role: "assistant", content: m.body });
    else if (m.kind === "staff") out.push({ role: "user", content: `(A reply from the MioDio team) ${m.body}` });
    else out.push({ role: "user", content: m.body });
  }
  return out;
}

function logError(step: string, error: unknown) {
  const code = (error as { code?: unknown })?.code;
  // A short code only: never the message, the client or the AI's text.
  console.error("assistant failed", step, typeof code === "string" ? code.slice(0, 40) : "error");
}

export async function answerInThread(input: AnswerInput, deps: AssistantDeps): Promise<AnswerOutcome> {
  const { store } = deps;
  let thread: ThreadRow | null = null;
  let conversationId: string | null = null;
  let ctx: AssistantContext | null = null;

  // Hands the question to a person (see the top of this file). Each step is
  // tried on its own, so one failure does not stop the others.
  async function handOff(reason: HandoffReason, summary: string): Promise<"handed_off"> {
    const th = thread!;
    try {
      await store.addHandoff({
        org_id: th.org_id, thread_id: th.id, message_id: input.messageId, reason,
        summary: summary || t(`summary.${reason}`),
      });
    } catch (e) { logError("handoff", e); }
    try {
      await store.postMessage({ org_id: th.org_id, thread_id: th.id, kind: "system", body: t("handoffNotice") });
    } catch (e) { logError("notice", e); }
    try { await store.pauseAssistant(th.id); } catch (e) { logError("pause", e); }
    if (conversationId) {
      try { await store.markHandedOff(conversationId); } catch (e) { logError("outcome", e); }
    }
    // The alert says what happened and links the thread; it never copies
    // the client's words or the summary (alerts can end up in emails).
    try {
      const org = (ctx?.orgName?.trim() || t("someClient")).slice(0, 120);
      for (const userId of await store.handoffRecipients(th.org_id, th.assignee_id)) {
        try {
          await deps.notify(userId, "messages", {
            title: t("alert.title", { org }), body: t("alert.body"), link: `/team/messages/${th.id}`, orgId: th.org_id,
          });
        } catch (e) { logError("alert", e); }
      }
    } catch (e) { logError("alert", e); }
    return "handed_off";
  }

  try {
    // 1. The thread, as the database has it.
    thread = await store.loadThread(input.threadId);
    if (!thread || thread.org_id !== input.orgId || !thread.assistant_on) return "skipped";

    // 2. The conversation and the context, for the thread's own company.
    const [history, context, instructions, listed, existing] = await Promise.all([
      store.loadHistory(thread.id),
      store.loadContext(thread.org_id, input.access),
      store.loadInstructions(),
      store.listedPriceCents(),
      store.findConversation(thread.id),
    ]);
    ctx = context;
    conversationId = existing;
    // Help pages for the client's latest message. Optional: if the search
    // fails, the assistant still answers from the company's own data.
    const latest = [...history].reverse().find((m) => m.kind === "client" && !m.is_internal_note);
    if (latest) {
      try {
        context.help = await store.searchHelp(latest.body, input.language ?? "en");
      } catch (e) {
        logError("help", e);
        context.help = null;
      }
    }
    const chat = toModelMessages(history.slice(-HISTORY));
    if (!chat.length || chat.at(-1)!.role !== "user") return "skipped";   // nothing to answer
    // Everything the client typed: amounts in it may be repeated back.
    const personText = history.filter((m) => m.kind === "client" && !m.is_internal_note).map((m) => m.body).join("\n");
    const allowed = [...listed, ...invoiceCents(context)];

    // The fixed instructions lead, then this client's context.
    const ask = async (extra: AiMessage[] = []) => {
      const result = await deps.runAiJob({
        job: "assistant", conversationId: conversationId ?? undefined, orgId: thread!.org_id, threadId: thread!.id,
        instructions: `${instructions}\n\n${SAY_YOU_ARE_AI}\n\n${contextText(context)}`, messages: [...chat, ...extra],
      });
      if (result.conversationId) conversationId = result.conversationId;
      return result;
    };

    // 3. and 4. The first answer.
    let result = await ask();
    if ("paused" in result) return await handOff(result.reason, "");
    let marker = parseHandoff(result.text);
    if (marker) return await handOff(marker.reason, marker.summary);
    let answer = result.text.trim();

    // 5. The price guard: one more try, then the fixed line.
    let check = checkPrices(answer, allowed, personText);
    if (!check.ok) {
      result = await ask([
        { role: "assistant", content: answer },
        { role: "user", content: t("priceRetry") },
      ]);
      if ("paused" in result) return await handOff(result.reason, "");
      marker = parseHandoff(result.text);
      if (marker) return await handOff(marker.reason, marker.summary);
      answer = result.text.trim();
      check = checkPrices(answer, allowed, personText);
    }
    if (!check.ok) {
      // Recorded without the AI's text: only how many amounts failed.
      try {
        await store.audit("ai.price_guard", thread.org_id, "threads", thread.id,
          "The AI Assistant named a price that is not listed; the fixed line was shown instead",
          { job: "assistant", conversation_id: conversationId, amounts: check.offending.length });
      } catch (e) { logError("audit", e); }
      if (!(await stillOn(store, thread.id))) return "dropped";
      await store.postMessage({
        org_id: thread.org_id, thread_id: thread.id, kind: "assistant", body: QUOTED_PRICE_FALLBACK, ai_sources: [],
      });
      await handOff("price", "");
      return "fallback";
    }
    if (!answer) return await handOff("unsure", "");

    // 6. Post the reply, unless a person took over while the AI was thinking.
    if (!(await stillOn(store, thread.id))) return "dropped";
    await store.postMessage({
      org_id: thread.org_id, thread_id: thread.id, kind: "assistant", body: answer.slice(0, MAX_BODY),
      ai_sources: sourcesOf(context),
    });
    return "answered";
  } catch (error) {
    logError("answer", error);
    // Something broke: tell the client a person will reply, if we can.
    if (thread && thread.assistant_on) {
      try { return await handOff("unavailable", ""); } catch (e) { logError("handoff", e); }
    }
    return "skipped";
  }
}

// Is the assistant still on in this thread? (A team reply switches it off.)
async function stillOn(store: AssistantStore, threadId: string): Promise<boolean> {
  const now = await store.loadThread(threadId);
  return !!now?.assistant_on;
}
