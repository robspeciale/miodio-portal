// The real outside world for the automatic MCC draft (chat-quote.ts): the
// database through the server's secret-key client (the draft is "Write:
// Server", like the session brief) and runAiJob for the AI. Errors are
// thrown with their code only, never row data (it holds the client's words).
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import { runAiJob } from "../ai/run";
import { draftMccQuoteFromChat, type ChatQuoteDeps } from "./chat-quote";
import { BOT_PROMPT_KEY } from "./propose";

function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("chat quote store"), { code: result.error.code ?? "db_error" });
  return result.data;
}

export function realChatQuoteDeps(db: SupabaseClient = createAdminClient()): ChatQuoteDeps {
  return {
    runAi: (input) => runAiJob(input),
    store: {
      async loadChat(sessionId) {
        const [chat, plan, quote] = await Promise.all([
          db.from("intake_sessions").select("org_id, transcript, answers").eq("id", sessionId).maybeSingle(),
          db.from("live_plans").select("recommendations").eq("intake_session_id", sessionId).maybeSingle(),
          db.from("quotes").select("id").eq("intake_session_id", sessionId).maybeSingle(),
        ]);
        const row = check(chat) as { org_id: string | null; transcript: unknown; answers: unknown } | null;
        if (!row) return null;
        const recs = (check(plan) as { recommendations: unknown } | null)?.recommendations;
        return {
          orgId: row.org_id, transcript: row.transcript, answers: row.answers,
          hasQuote: !!check(quote),
          recommended: Array.isArray(recs) ? recs.map((r) => (r as { offer?: unknown })?.offer).filter((k): k is string => typeof k === "string") : [],
        };
      },
      async loadStandard() {
        return check(await db.from("standard_bots").select("id, name, description").eq("active", true).order("position")) as
          { id: string; name: string; description: string }[];
      },
      async loadInstructions() {
        const row = check(await db.from("ai_prompts").select("body").eq("key", BOT_PROMPT_KEY)
          .order("version", { ascending: false }).limit(1).maybeSingle()) as { body: string } | null;
        return row?.body ?? null;
      },
      async saveQuote(sessionId, offer, fill, bots) {
        return check(await db.rpc("mcc_chat_quote_draft", { p_session: sessionId, p_offer: offer, p_fill: fill, p_bots: bots })) as string | null;
      },
    },
  };
}

// For the brief's after() step: never throws (the brief already ran).
export async function runChatQuote(sessionId: string): Promise<void> {
  try {
    await draftMccQuoteFromChat(sessionId, realChatQuoteDeps());
  } catch (error) {
    console.error("mcc chat quote failed", (error as { code?: string })?.code ?? "error");
  }
}
