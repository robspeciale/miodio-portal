// The real outside world for the Intake Chat and the brief: the database
// through the server's secret-key client (chats and briefs are "Write:
// Server" in the Build spec), runAiJob for the AI, and the alerts sender.
// Every write goes through the narrow functions in migration
// 20261212105000_intake_chat.sql. Database errors are thrown with their code
// only (never row data, which can hold the visitor's words).
import "server-only";
import { currentPriceCents, foundingNote, sayableCents } from "@/lib/billing/founding";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import { runAiJob } from "../ai/run";
import { alertAfter } from "../alerts/dispatch";
import type { OfferInfo, PlanItem } from "./format";
import type { ChatDeps, IntakeStore, SessionRow, TranscriptEntry } from "./chat";
import type { BookDeps, BookStore } from "./book";
import type { ContactDeps } from "./contact";
import { pickTimes, reviewCalendar } from "./calendar";
import { sendAccountLink } from "../capture/writes";
import { underLimit } from "../capture/rate-limit";
import type { BriefDeps, BriefSession, BriefStore } from "./brief";
import { scheduleBrief } from "./brief";

export function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("intake store"), { code: result.error.code ?? "db_error" });
  return result.data;
}

// The budget range as stored ("[300000,600000)"), as cents. An empty side
// means no limit on that side.
export function readRange(range: string | null): { lowCents: number | null; highCents: number | null } | null {
  const m = range?.match(/^[[(](\d*),(\d*)[\])]$/);
  if (!m || (!m[1] && !m[2])) return null;
  return { lowCents: m[1] ? Number(m[1]) : null, highCents: m[2] ? Number(m[2]) : null };
}

const transcript = (v: unknown): TranscriptEntry[] =>
  Array.isArray(v)
    ? v.filter((e): e is TranscriptEntry => !!e && (e.role === "user" || e.role === "assistant") && typeof e.text === "string")
    : [];

const planItems = (v: unknown): PlanItem[] =>
  Array.isArray(v)
    ? v.filter((i) => i && typeof i.offer === "string").map((i) => ({ offer: i.offer, reason: typeof i.reason === "string" ? i.reason : "" }))
    : [];

// The active services, in catalog order, with the prices the AI may state. The
// parts of an order (an extra app, a screen pack) are not services to
// recommend: they come from the price list (src/lib/orders/store.ts).
async function loadOffers(db: SupabaseClient): Promise<OfferInfo[]> {
  const rows = check(await db.from("offers")
    .select("key, name, description, pricing, list_price_cents, founding_price_cents")
    .eq("active", true).or("order_group.is.null,buy_online.is.true").order("sort_order")) as {
      key: string; name: string; description: string | null; pricing: "listed" | "quoted";
      list_price_cents: number | null; founding_price_cents: number | null;
    }[];
  return rows.map((o) => ({
    key: o.key, name: o.name, description: o.description, pricing: o.pricing,
    priceCents: o.pricing === "listed" ? currentPriceCents(o) : null,
    allowedCents: sayableCents(o), foundingNote: foundingNote(o),
  }));
}

// The newest version of one instruction.
async function loadPrompt(db: SupabaseClient, key: string) {
  return check(await db.from("ai_prompts").select("version, body").eq("key", key)
    .order("version", { ascending: false }).limit(1).maybeSingle()) as { version: number; body: string } | null;
}

async function audit(db: SupabaseClient, action: string, orgId: string | null, targetId: string, summary: string,
  details: Record<string, unknown>) {
  check(await db.rpc("log_audit_event", {
    p_action: action, p_org: orgId, p_target_table: "intake_sessions", p_target_id: targetId,
    p_summary: summary, p_details: details,
  }));
}

// When this chat's Clarity Call is, or null (none, cancelled or over).
export async function bookedReview(sessionId: string, db: SupabaseClient): Promise<string | null> {
  const row = check(await db.from("bookings").select("starts_at").eq("intake_session_id", sessionId)
    .eq("booking_type", "plan_review").eq("status", "confirmed").gt("ends_at", new Date().toISOString())
    .order("starts_at").limit(1).maybeSingle()) as { starts_at: string } | null;
  return row ? new Date(row.starts_at).toISOString() : null;
}

// When this chat's Strategy Session is, once it is paid for (null: not yet).
async function paidSession(sessionId: string, db: SupabaseClient): Promise<string | null> {
  const row = check(await db.from("bookings").select("starts_at").eq("intake_session_id", sessionId)
    .in("booking_type", ["clarity_remote", "clarity_onsite"]).not("paid_at", "is", null).in("status", ["held", "confirmed"])
    .gt("ends_at", new Date().toISOString()).limit(1).maybeSingle()) as { starts_at: string } | null;
  return row ? new Date(row.starts_at).toISOString() : null;
}

// The Clarity Call times to show now; null when the calendar is not available.
export async function reviewTimes(): Promise<string[] | null> {
  const open = await reviewCalendar().openTimes();
  return open && pickTimes(open);
}

export function supabaseIntakeStore(db: SupabaseClient): IntakeStore {
  return {
    async loadSession(id) {
      const row = check(await db.from("intake_sessions")
        .select("id, user_id, org_id, chat_mode, ai_conversation_id, transcript, budget_range, contact_requested_at, ai_notice_at")
        .eq("id", id).maybeSingle()) as (Omit<SessionRow, "has_budget" | "transcript" | "review_starts_at" | "contact_left" | "consented">
          & { transcript: unknown; budget_range: string | null; contact_requested_at: string | null; ai_notice_at: string | null }) | null;
      if (!row) return null;
      const { budget_range, contact_requested_at, ai_notice_at, ...rest } = row;
      const [review, session] = await Promise.all([bookedReview(id, db), paidSession(id, db)]);
      return {
        ...rest, transcript: transcript(row.transcript), has_budget: budget_range !== null,
        contact_left: contact_requested_at !== null, consented: ai_notice_at !== null,
        review_starts_at: review, paid_session_at: session,
      };
    },
    async startSession(userId, referralCode, trafficSource, consent) {
      const row = check(await db.from("intake_sessions")
        .insert({
          user_id: userId, referral_code: referralCode, traffic_source: trafficSource ?? {},
          ...(consent ? { ai_notice_version: consent, ai_notice_at: new Date().toISOString() } : {}),
        })
        .select("id").single()) as { id: string };
      return row.id;
    },
    async saveConsent(sessionId, userId, version) {
      // Only where none is saved yet, so the first time they agreed stays.
      check(await db.from("intake_sessions").update({ ai_notice_version: version, ai_notice_at: new Date().toISOString() })
        .eq("id", sessionId).eq("user_id", userId).is("ai_notice_at", null));
    },
    async saveTurn(sessionId, userId, changes) {
      check(await db.rpc("intake_chat_save", { p_session: sessionId, p_user: userId, p_changes: changes }));
    },
    async savePlan(sessionId, recommendations, alternatives) {
      return check(await db.rpc("intake_chat_save_plan", {
        p_session: sessionId, p_recommendations: recommendations, p_alternatives: alternatives,
      })) as string;
    },
    async planId(sessionId) {
      const row = check(await db.from("live_plans").select("id").eq("intake_session_id", sessionId).maybeSingle()) as { id: string } | null;
      return row?.id ?? null;
    },
    loadOffers: () => loadOffers(db),
    loadPrompt: (key) => loadPrompt(db, key),
    audit: (...args) => audit(db, ...args),
  };
}

export function supabaseBriefStore(db: SupabaseClient): BriefStore {
  return {
    async loadSession(id) {
      const row = check(await db.from("intake_sessions")
        .select("id, org_id, user_id, chat_mode, transcript, answers, budget_range")
        .eq("id", id).maybeSingle()) as (Omit<BriefSession, "budget" | "transcript"> & { transcript: unknown; budget_range: string | null }) | null;
      if (!row) return null;
      const { budget_range, ...rest } = row;
      return { ...rest, transcript: transcript(row.transcript), budget: readRange(budget_range) };
    },
    async loadPlan(sessionId) {
      const row = check(await db.from("live_plans").select("recommendations, alternatives")
        .eq("intake_session_id", sessionId).maybeSingle()) as { recommendations: unknown; alternatives: unknown } | null;
      return row ? { recommendations: planItems(row.recommendations), alternatives: planItems(row.alternatives) } : null;
    },
    async loadContact(orgId, userId) {
      // Company: the organization's name. Name: from the newest booking, else
      // the account. Email: the account's (confirmed) address.
      const [org, booking, user] = await Promise.all([
        db.from("organizations").select("name").eq("id", orgId).maybeSingle(),
        db.from("bookings").select("attendee_name, attendee_email").eq("org_id", orgId)
          .order("created_at", { ascending: false }).limit(1).maybeSingle(),
        userId ? db.auth.admin.getUserById(userId) : Promise.resolve(null),
      ]);
      const b = check(booking) as { attendee_name: string | null; attendee_email: string | null } | null;
      const account = user && !user.error ? user.data.user : null;
      const metaName = account?.user_metadata?.full_name ?? account?.user_metadata?.name;
      return {
        name: b?.attendee_name ?? (typeof metaName === "string" ? metaName : null),
        email: account?.email ?? b?.attendee_email ?? null,
        company: (check(org) as { name: string } | null)?.name ?? null,
      };
    },
    loadOffers: () => loadOffers(db),
    loadPrompt: (key) => loadPrompt(db, key),
    async saveBrief(orgId, sessionId, brief, model, promptVersion) {
      return check(await db.rpc("intake_brief_save", {
        p_org: orgId, p_session: sessionId, p_brief: brief, p_model: model.slice(0, 200), p_prompt_version: promptVersion,
      })) as number;
    },
    audit: (...args) => audit(db, ...args),
  };
}

export function realChatDeps(db: SupabaseClient = createAdminClient()): ChatDeps {
  return { store: supabaseIntakeStore(db), runAi: (input) => runAiJob(input), scheduleBrief, openTimes: reviewTimes };
}

export function realBookDeps(db: SupabaseClient = createAdminClient()): BookDeps {
  const { loadSession, saveTurn } = supabaseIntakeStore(db);
  const saveReview: BookStore["saveReview"] = async (sessionId, userId, input, b) => {
    check(await db.rpc("intake_plan_review_save", {
      p_session: sessionId, p_user: userId, p_uid: b.uid, p_event_type_id: b.eventTypeId, p_starts: b.starts, p_ends: b.ends,
      p_name: input.name, p_email: input.email, p_host_email: b.hostEmail, p_host_name: b.hostName,
    }));
  };
  const who = (p_session: string, p_user: string) => ({ p_session, p_user });
  const claimReview: BookStore["claimReview"] = async (s, u) => check(await db.rpc("intake_review_claim", who(s, u))) === true;
  const releaseReview: BookStore["releaseReview"] = async (s, u) => { check(await db.rpc("intake_review_release", who(s, u))); };
  return {
    store: { loadSession, saveTurn, saveReview, claimReview, releaseReview },
    calendar: reviewCalendar(),
    scheduleBrief,
  };
}

export function realContactDeps(portalOrigin: string, db: SupabaseClient = createAdminClient()): ContactDeps {
  const { loadSession, saveTurn } = supabaseIntakeStore(db);
  return {
    store: {
      loadSession, saveTurn,
      async saveContact(sessionId, userId, c) {
        const saved = check(await db.rpc("intake_contact_save", {
          p_session: sessionId, p_user: userId, p_name: c.name, p_email: c.email, p_phone: c.phone,
        })) as { org_id: string | null; needs_account: boolean; first: boolean };
        return { orgId: saved.org_id, needsAccount: saved.needs_account, first: saved.first };
      },
    },
    // At most 3 an hour per address, so nobody can flood someone else's inbox.
    sendAccountLink: async (email) => ((await underLimit(db, "plan_email", email)) ? sendAccountLink(db, email, portalOrigin) : "rate_limited"),
    alertTeam: (sessionId, orgId) => alertAfter({ type: "chatContact", sessionId, orgId }),
    scheduleBrief,
  };
}

export function realBriefDeps(db: SupabaseClient = createAdminClient()): BriefDeps {
  return {
    store: supabaseBriefStore(db),
    runAi: (input) => runAiJob(input),
    alert: (orgId) => alertAfter({ type: "leadBrief", orgId }),
  };
}

// The newest chat of a lead company, or null.
export async function newestSessionOf(orgId: string, db: SupabaseClient = createAdminClient()): Promise<string | null> {
  const row = check(await db.from("intake_sessions").select("id").eq("org_id", orgId)
    .order("created_at", { ascending: false }).limit(1).maybeSingle()) as { id: string } | null;
  return row?.id ?? null;
}
