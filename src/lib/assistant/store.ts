// The real outside world for the AI Assistant (src/lib/assistant/answer.ts):
// the database through the server's secret-key client.
//
// The secret key is used because the assistant's messages, handoffs and
// cost rows are server work ("Assistant and system rows: Server" in the
// Build spec). The secret key skips row-level security, so EVERY read of
// client data below is pinned to one company with .eq("org_id", orgId),
// where orgId is the thread row's own company. Nothing here ever takes a
// company id from a message.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssistantStore, HistoryMessage, ThreadRow } from "./answer";
import type { AssistantContext } from "./context";

// Stops on a database error with its code only (never row data).
function must<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("assistant store"), { code: result.error.code ?? "db_error" });
  return result.data;
}

// How much of each kind the model is given, at most.
const LIMIT = { projects: 20, milestones: 100, approvals: 20, invoices: 20, history: 30, help: 3 };

export function supabaseAssistantStore(db: SupabaseClient): AssistantStore {
  return {
    async loadThread(threadId) {
      return must(await db.from("threads").select("id, org_id, assistant_on, assignee_id")
        .eq("id", threadId).maybeSingle()) as ThreadRow | null;
    },

    async loadHistory(threadId) {
      // Newest first (to take the last ones), then turned oldest first.
      // Internal notes are never read: they are for the team only.
      const rows = (must(await db.from("messages").select("kind, body, is_internal_note, author_id, created_at")
        .eq("thread_id", threadId).eq("is_internal_note", false)
        .order("created_at", { ascending: false }).limit(LIMIT.history)) ?? []) as (HistoryMessage & { author_id: string | null; created_at: string })[];
      // A client's words go to the AI only if that person agreed to the AI
      // notice first. A colleague in the same thread may not have, and what
      // someone wrote before they agreed was meant for the team only.
      const writers = [...new Set(rows.flatMap((m) => (m.kind === "client" && m.author_id ? [m.author_id] : [])))];
      const agreements = (must(await db.from("ai_notice_agreements").select("user_id, agreed_at").in("user_id", writers)) ?? []) as { user_id: string; agreed_at: string }[];
      const agreedAt = new Map(agreements.map((a) => [a.user_id, Date.parse(a.agreed_at)]));
      const mayRead = (m: (typeof rows)[number]) =>
        m.kind !== "client" || Date.parse(m.created_at) >= (agreedAt.get(m.author_id ?? "") ?? Infinity);
      return rows.filter(mayRead)
        .map(({ kind, body, is_internal_note }) => ({ kind, body, is_internal_note })).reverse();
    },

    async loadContext(orgId, access) {
      const org = must(await db.from("organizations").select("name").eq("id", orgId).maybeSingle()) as { name: string } | null;
      const ctx: AssistantContext = { orgName: org?.name ?? null, projects: null, milestones: null, approvals: null, invoices: null };
      if (access.projects) {
        ctx.projects = must(await db.from("projects").select("id, name, status, due_date")
          .eq("org_id", orgId).order("created_at", { ascending: false }).limit(LIMIT.projects)) ?? [];
        ctx.milestones = must(await db.from("project_milestones").select("project_id, title, status, due_date, position")
          .eq("org_id", orgId).order("position").limit(LIMIT.milestones)) ?? [];
      }
      if (access.approvals) {
        // Only the items waiting on the client ("open approvals").
        ctx.approvals = must(await db.from("approval_items").select("title, due_date")
          .eq("org_id", orgId).eq("status", "waiting").gt("current_version", 0)
          .order("due_date", { ascending: true, nullsFirst: false }).limit(LIMIT.approvals)) ?? [];
      }
      if (access.invoices) {
        // Drafts are not sent yet and voided ones no longer count.
        ctx.invoices = must(await db.from("invoices")
          .select("number, description, status, total_cents, amount_due_cents, due_date")
          .eq("org_id", orgId).in("status", ["open", "paid", "uncollectible"])
          .order("created_at", { ascending: false }).limit(LIMIT.invoices)) ?? [];
      }
      return ctx;
    },

    async searchHelp(words, language) {
      // Help pages are not company data: the same for every client. The
      // secret key skips the reading rules, so the audiences are named here:
      // client and public pages only (never lead-only ones, never drafts;
      // the search function returns published pages only).
      const search = async (lang: string) => (must(await db.rpc("search_help_articles", {
        p_query: words.slice(0, 1000), p_language: lang, p_audiences: ["client", "public"], p_limit: LIMIT.help,
      })) as { title: string; body: string; rank: number }[] | null ?? [])
        // An empty search lists every page with rank 0: keep real matches only.
        .filter((r) => r.rank > 0).map((r) => ({ title: r.title, body: r.body }));
      const found = await search(language);
      // Nothing in the writer's language (few pages are translated yet):
      // the English pages, which the assistant can still answer from.
      return found.length || language === "en" ? found : search("en");
    },

    async loadInstructions() {
      const row = must(await db.from("ai_prompts").select("body").eq("key", "assistant.instructions")
        .order("version", { ascending: false }).limit(1).maybeSingle()) as { body: string } | null;
      if (!row) throw Object.assign(new Error("assistant store"), { code: "no_instructions" });
      return row.body;
    },

    async listedPriceCents() {
      const rows = must(await db.from("offers").select("list_price_cents, founding_price_cents")
        .eq("pricing", "listed").eq("active", true)) as { list_price_cents: number | null; founding_price_cents: number | null }[] | null;
      return (rows ?? []).flatMap((r) => [r.list_price_cents, r.founding_price_cents]).filter((c): c is number => c !== null);
    },

    async findConversation(threadId) {
      const row = must(await db.from("ai_conversations").select("id").eq("thread_id", threadId).eq("job", "assistant")
        .order("created_at", { ascending: false }).limit(1).maybeSingle()) as { id: string } | null;
      return row?.id ?? null;
    },

    async postMessage(row) {
      must(await db.from("messages").insert({ ...row, ai_sources: row.ai_sources ?? null }));
    },

    async addHandoff(row) {
      must(await db.from("ai_handoffs").insert(row));
    },

    async pauseAssistant(threadId) {
      must(await db.from("threads").update({ assistant_on: false }).eq("id", threadId));
    },

    async markHandedOff(conversationId) {
      must(await db.from("ai_conversations").update({ outcome: "handed_off" }).eq("id", conversationId));
    },

    async audit(action, orgId, table, target, summary, details) {
      must(await db.rpc("log_audit_event", {
        p_action: action, p_org: orgId, p_target_table: table, p_target_id: target, p_summary: summary, p_details: details,
      }));
    },

    async handoffRecipients(orgId, assigneeId) {
      if (assigneeId) return [assigneeId];
      // The company's assigned managers who may use messages there
      // (public.alert_audience, migration 20261208002000).
      const rows = must(await db.rpc("alert_audience", { p_org: orgId, p_audience: "managers", p_perms: ["messages.use"] })) as
        { user_id: string }[] | null;
      return (rows ?? []).map((r) => r.user_id);
    },
  };
}
