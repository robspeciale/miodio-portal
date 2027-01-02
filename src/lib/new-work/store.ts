// The real outside world for new work: the database through the server's
// secret-key client (requests are "Write: Server" in the Build spec),
// runAiJob for the AI, and the audit log. Every write goes through the
// narrow functions in migration 20261212106000_new_work.sql, which check
// the person's rights again themselves. Database errors are thrown with
// their code only (never row data, which holds the client's words).
import "server-only";
import { sayableCents } from "@/lib/billing/founding";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import { runAiJob } from "../ai/run";
import type { OfferInfo, Scope, TranscriptEntry } from "./format";
import type { InterviewDeps, NewWorkStore, RequestRow } from "./interview";
import type { QuoteDraftDeps, QuoteDraftStore } from "./quote-draft";

function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("new work store"), { code: result.error.code ?? "db_error" });
  return result.data;
}

const transcript = (v: unknown): TranscriptEntry[] =>
  Array.isArray(v)
    ? v.filter((e): e is TranscriptEntry => !!e && (e.role === "user" || e.role === "assistant") && typeof e.text === "string")
    : [];

// Only text parts of a saved scope (the database already checked them).
export const scopeOf = (v: unknown): Scope =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string")) as Scope
    : {};

function supabaseNewWorkStore(db: SupabaseClient): NewWorkStore & QuoteDraftStore {
  return {
    async loadRequest(id) {
      const row = check(await db.from("new_work_requests")
        .select("id, org_id, requested_by, status, mode, transcript, scope, ai_conversation_id, quote_id, created_at")
        .eq("id", id).maybeSingle()) as (Omit<RequestRow, "transcript" | "scope"> & { transcript: unknown; scope: unknown }) | null;
      return row ? { ...row, transcript: transcript(row.transcript), scope: scopeOf(row.scope) } : null;
    },
    async loadOffers(): Promise<OfferInfo[]> {
      const rows = check(await db.from("offers")
        .select("key, name, description, pricing, list_price_cents, founding_price_cents")
        // Only whole services: the parts on the price list are ordered, not chatted about.
        .or("order_group.is.null,buy_online.is.true")
        .eq("active", true).order("sort_order")) as {
          key: string; name: string; description: string | null; pricing: "listed" | "quoted";
          list_price_cents: number | null; founding_price_cents: number | null;
        }[];
      return rows.map((o) => ({
        key: o.key, name: o.name, description: o.description, pricing: o.pricing,
        allowedCents: o.pricing === "listed"
          ? sayableCents(o) : [],
      }));
    },
    async loadPrompt(key) {
      return check(await db.from("ai_prompts").select("version, body").eq("key", key)
        .order("version", { ascending: false }).limit(1).maybeSingle()) as { version: number; body: string } | null;
    },
    async saveTurn(requestId, userId, changes) {
      check(await db.rpc("new_work_save_turn", { p_request: requestId, p_user: userId, p_changes: changes }));
    },
    async createQuote(requestId, staffId, draft, conversationId) {
      return check(await db.rpc("new_work_quote_draft", {
        p_request: requestId, p_staff: staffId, p_draft: draft, p_conversation: conversationId,
      })) as string;
    },
    async markPaused(requestId, staffId) {
      check(await db.rpc("new_work_mark_paused", { p_request: requestId, p_staff: staffId }));
    },
    async agreedToAi(userId, by) {
      if (!userId) return false;
      return check(await db.from("ai_notice_agreements").select("user_id")
        .eq("user_id", userId).lte("agreed_at", by).maybeSingle()) !== null;
    },
    async audit(action, orgId, targetId, summary, details) {
      check(await db.rpc("log_audit_event", {
        p_action: action, p_org: orgId, p_target_table: "new_work_requests", p_target_id: targetId,
        p_summary: summary, p_details: details,
      }));
    },
  };
}

// Starts a request (public.new_work_start). Returns its id.
export async function startRequest(orgId: string, userId: string, db: SupabaseClient = createAdminClient()): Promise<string> {
  return check(await db.rpc("new_work_start", { p_org: orgId, p_user: userId })) as string;
}

// Sends a request to the team (public.new_work_submit). scope: the form's
// answers, when the client used the form. Returns the company id.
export async function submitRequest(requestId: string, userId: string, scope: Scope | null,
  db: SupabaseClient = createAdminClient()): Promise<string> {
  return check(await db.rpc("new_work_submit", { p_request: requestId, p_user: userId, p_scope: scope })) as string;
}

export function realInterviewDeps(db: SupabaseClient = createAdminClient()): InterviewDeps {
  return { store: supabaseNewWorkStore(db), runAi: (input) => runAiJob(input) };
}

export function realQuoteDraftDeps(db: SupabaseClient = createAdminClient()): QuoteDraftDeps {
  return { store: supabaseNewWorkStore(db), runAi: (input) => runAiJob(input) };
}
