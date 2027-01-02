// "Create quote draft": turns a sent new-work request into a draft quote in
// the existing quotes system (src/lib/agreements, /team/quotes), linked back
// to the request (Build spec flow 5 steps 2-4, flow 11 step 4).
//
//   await draftQuote({ requestId, staffId }, deps)    the AI drafts it
//   await draftQuoteByHand({ requestId, staffId }, deps)  no AI (it is paused)
//
// The AI draft, in order:
//   1. Reads the request. It must be sent and have no quote yet.
//   2. Asks the AI through runAiJob (job "quote_draft"): the editable words
//      from ai_prompts, the catalog WITHOUT prices, the answer format; then
//      the request (scope and interview) as one message.
//   3. Reads the title, scope and lines. Lines name catalog offers only and
//      never carry a price: a listed offer takes its catalog price in the
//      database, and a quoted one (AI Fibers, Custom Software) waits for a
//      person to price it.
//   4. The price guard over everything saved (listed prices and amounts the
//      client typed pass). A fail is asked once more; a second fail saves
//      QUOTED_PRICE_FALLBACK as the scope, empties failing lines and writes
//      an audit entry.
//   5. Saves the quote as an AI draft (status ai_draft) and links it.
// When runAiJob answers "paused", nothing is drafted: the request is marked
// so the team screen says "AI is paused", and a staff member can start the
// quote by hand (draftQuoteByHand copies the client's own scope words).
// A person on the team prices and approves every quote, as already built.
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { QUOTED_PRICE_FALLBACK } from "../ai/price-guard";
import type { RunAiJobInput, RunAiJobResult } from "../ai/run";
import type { AiMessage } from "../ai/providers";
import {
  QUESTION_KEYS, cleanLines, personTextOf, quoteInstructions, quotePriceCheck, readQuoteDraft, requestText, splitAnswer,
  type DraftLine, type Scope,
} from "./format";
import type { NewWorkStore, RequestRow } from "./interview";

const t = createTranslator({ locale: "en", messages, namespace: "newWork.server" });

export const QUOTE_PROMPT_KEY = "new_work.quote_draft";

// What public.new_work_quote_draft saves.
export type QuoteDraftInput = { source: "ai" | "staff"; title: string; scope: string; items: DraftLine[] };

export interface QuoteDraftStore extends Pick<NewWorkStore, "loadRequest" | "loadOffers" | "loadPrompt" | "audit"> {
  createQuote(requestId: string, staffId: string, draft: QuoteDraftInput, conversationId: string | null): Promise<string>;
  markPaused(requestId: string, staffId: string): Promise<void>;
  // Had this client agreed to the AI notice (src/lib/ai-notice) by this time?
  agreedToAi(userId: string | null, by: string): Promise<boolean>;
}

export type QuoteDraftDeps = {
  store: QuoteDraftStore;
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
};

export type DraftResult = { notReady: true } | { paused: true } | { quoteId: string };

const RETRY_NOTE = "(Note from the MioDio portal: your last draft stated a dollar amount that is not a listed catalog price or a figure the client typed, or it was not in the required format. Write it again without any amount, in the required format.)";

// Only a sent request with no quote yet becomes a quote.
const ready = (r: RequestRow | null): r is RequestRow => !!r && r.status === "submitted" && !r.quote_id;

// The client's own scope as plain text (used by the hand-made draft, and
// as the title when the AI gives none). Labels from messages/en.json.
export function scopeAsText(scope: Scope): string {
  return QUESTION_KEYS.filter((k) => scope[k]).map((k) => `${t(`labels.${k}`)}: ${scope[k]}`).join("\n");
}
const titleOf = (scope: Scope) => (scope.title || t("defaultTitle")).slice(0, 200);
// The offer the interview proposed, as one unpriced line (or none).
const proposedLine = (scope: Scope): DraftLine[] =>
  scope.offer ? [{ offer: scope.offer, description: "", quantity: 1 }] : [];

export async function draftQuote(input: { requestId: string; staffId: string }, deps: QuoteDraftDeps): Promise<DraftResult> {
  const { store } = deps;
  const request = await store.loadRequest(input.requestId);
  if (!ready(request)) return { notReady: true };

  // A client who chose the plain form instead of the AI: their words never go
  // to the AI, so the draft is made from their own scope, as by hand. Agreeing
  // later, for something else, doesn't change that: only an agreement from
  // before this request counts.
  if (request.mode === "form" && !(await store.agreedToAi(request.requested_by, request.created_at))) return draftQuoteByHand(input, deps);

  const paused = async (): Promise<DraftResult> => {
    await store.markPaused(request.id, input.staffId);
    return { paused: true };
  };
  const rules = await store.loadPrompt(QUOTE_PROMPT_KEY);
  if (!rules) return paused();
  const offers = await store.loadOffers();
  // Amounts the client typed may be repeated. The scope counts as the
  // client's words only when they filled it in themselves (the form).
  const typed = personTextOf(request.transcript, request.mode === "form" ? request.scope : {});

  const base: RunAiJobInput = {
    job: "quote_draft",
    orgId: request.org_id,
    instructions: quoteInstructions(rules.body, offers),
    messages: [{ role: "user", content: requestText(request.scope, request.transcript) }],
    maxOutputTokens: 2000,
  };
  const ask = (extra: AiMessage[] = [], conversationId?: string) =>
    deps.runAi({ ...base, conversationId, messages: [...base.messages, ...extra] });

  let answer = await ask();
  if ("paused" in answer) return paused();
  let draft = readQuoteDraft(splitAnswer(answer.text).json, offers);
  let check = quotePriceCheck(draft, offers, typed);

  if (!check.ok || (!draft.scope && draft.items.length === 0)) {
    const second = await ask([{ role: "assistant", content: answer.text || "(empty)" }, { role: "user", content: RETRY_NOTE }],
      answer.conversationId);
    if (!("paused" in second)) {
      answer = second;
      draft = readQuoteDraft(splitAnswer(second.text).json, offers);
      check = quotePriceCheck(draft, offers, typed);
    }
    if (!check.ok) {
      // Twice over: the fixed line as the scope, a title from the client's
      // own scope, and lines without failing words. Audited (counts only).
      draft = { title: titleOf(request.scope), scope: QUOTED_PRICE_FALLBACK, items: cleanLines(draft.items, offers, typed) };
      await store.audit("ai.price_fallback", request.org_id, request.id,
        "The quote draft stated a price that is not listed twice; the fixed line was saved instead",
        { job: "quote_draft", amounts: check.offending.length });
    }
  }

  const items = cleanLines(draft.items.length ? draft.items : proposedLine(request.scope), offers, typed);
  const quoteId = await store.createQuote(request.id, input.staffId, {
    source: "ai",
    title: draft.title || titleOf(request.scope),
    scope: draft.scope || scopeAsText(request.scope),
    items,
  }, answer.conversationId);
  return { quoteId };
}

// The AI is paused: a staff member starts the quote by hand. The client's
// own scope words become the scope, and the offer the interview proposed
// (if any) the one unpriced line. No AI is involved.
export async function draftQuoteByHand(input: { requestId: string; staffId: string }, deps: { store: QuoteDraftStore }): Promise<DraftResult> {
  const request = await deps.store.loadRequest(input.requestId);
  if (!ready(request)) return { notReady: true };
  const quoteId = await deps.store.createQuote(request.id, input.staffId, {
    source: "staff", title: titleOf(request.scope), scope: scopeAsText(request.scope), items: proposedLine(request.scope),
  }, null);
  return { quoteId };
}
