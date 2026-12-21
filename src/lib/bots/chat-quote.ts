// The automatic MCC proposal from a website chat (MCC bots, part 3; Rob
// 2026-12-21: "Automatic, but have the Button option as a backup").
//
//   await draftMccQuoteFromChat(intakeSessionId, deps)
//
// Runs after the response, each time a chat that belongs to a lead company
// is saved (the same moments its session brief is rewritten: the visitor
// confirms their email, books a Strategy Session, or adds answers). In order:
//   1. Loads the chat. Nothing happens if it has no company yet, already has
//      its automatic draft (one per chat), or its plan does not recommend
//      MioDio Command Center.
//   2. Turns the chat into notes (chat-notes.ts) and asks the same bot
//      proposer as the notes upload (propose.ts, source "chat"): it matches
//      the standard bots, suggests extra ones and groups small jobs.
//   3. Saves an AI draft quote with the plan's line and the bots, all of them
//      "suggested" (public.mcc_chat_quote_draft). The price comes from the
//      catalog; the AI never sets one.
// When the AI is paused, nothing is saved: a later save tries again, and the
// team can press "Draft from the chat" on a quote they start by hand.
//
// The outside world is passed in, so the tests use pretend ones.
import type { RunAiJobInput, RunAiJobResult } from "@/lib/ai/run";
import { chatNotes } from "./chat-notes";
import { proposeBotsFromNotes, type NewBot } from "./propose";
import type { MccPlan } from "./rules";

export type ChatForQuote = {
  orgId: string | null;
  transcript: unknown;
  answers: unknown;
  hasQuote: boolean; // this chat already has its automatic draft
  recommended: string[]; // offer keys the chat recommended, in order
};

export interface ChatQuoteStore {
  loadChat(sessionId: string): Promise<ChatForQuote | null>;
  loadStandard(): Promise<{ id: string; name: string; description: string }[]>;
  loadInstructions(): Promise<string | null>;
  // Returns the new quote's id, or null when the chat already has one.
  saveQuote(sessionId: string, offer: "mcc_starter" | "mcc_full", fill: Record<string, string>, bots: NewBot[]): Promise<string | null>;
}

export type ChatQuoteDeps = {
  store: ChatQuoteStore;
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
};

export type ChatQuoteResult =
  | { skipped: "noCompany" | "hasQuote" | "notMcc" | "noWords" }
  | { paused: true }
  | { quoteId: string | null; bots: number };

// The first MCC plan the chat recommended (alternatives do not count).
export function chatPlan(recommended: string[]): { offer: "mcc_starter" | "mcc_full"; plan: MccPlan } | null {
  for (const key of recommended) {
    if (key === "mcc_starter") return { offer: key, plan: "starter" };
    if (key === "mcc_full") return { offer: key, plan: "full" };
  }
  return null;
}

export async function draftMccQuoteFromChat(sessionId: string, deps: ChatQuoteDeps): Promise<ChatQuoteResult> {
  const { store } = deps;
  // 1. Is there anything to draft?
  const chat = await store.loadChat(sessionId);
  if (!chat?.orgId) return { skipped: "noCompany" };
  if (chat.hasQuote) return { skipped: "hasQuote" };
  const pick = chatPlan(chat.recommended);
  if (!pick) return { skipped: "notMcc" };
  const notes = chatNotes(chat.transcript, chat.answers);
  if (!notes.ok) return { skipped: "noWords" };

  // 2. The bots, from the client's own words.
  const result = await proposeBotsFromNotes({
    orgId: chat.orgId, plan: pick.plan, notes: notes.text, source: "chat",
    standard: await store.loadStandard(), existing: [],
    current: { purpose: null, scope: null, timeline: null },
  }, { runAi: deps.runAi, loadInstructions: () => store.loadInstructions() });
  if ("paused" in result) return { paused: true };

  // 3. The draft quote (the database refuses a second one for this chat).
  const quoteId = await store.saveQuote(sessionId, pick.offer, result.fill, result.bots);
  return { quoteId, bots: result.bots.length };
}
