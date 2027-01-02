"use server";
// Server actions for the CLIENT "Refer and earn" page (/refer).
//
// Each one runs as the signed-in person: the database functions check
// referrals.share for their company and refuse every change while a
// superadmin is viewing as a client. The action refuses that case first too,
// so the answer is a clear key. Answers: { ok: true } or { ok: false, error }
// with a key whose words are in messages/en.json "referrals.errors".
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { alertAfter } from "@/lib/alerts/dispatch";
import { isUuid } from "@/lib/billing/queries";
import { signedCaller } from "@/lib/supabase/signed-call";
import { parseCode, parseEmail } from "./code";

export type ReferralErrorKey = "notAllowed" | "badInput" | "taken" | "self" | "tooMany" | "generic" | "notFound" | "reason"
  | "terms" | "termsChanged" | "customersOnly" | "balanceChanged" | "already" | "inPayout";
export type ReferralResult = { ok: true } | { ok: false; error: ReferralErrorKey };

// A signed-in client (not the team, not viewing as).
async function client() {
  const auth = await getAuth();
  if (!auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs) return null;
  return auth.supabase;
}

// Database errors that a person can do something about.
function fromDb(code: string | undefined): ReferralResult {
  if (code === "42501") return { ok: false, error: "notAllowed" };
  if (code === "22023") return { ok: false, error: "badInput" };
  if (code === "23514") return { ok: false, error: "self" };
  if (code === "54000") return { ok: false, error: "tooMany" };
  console.error("referral action failed", code ?? "unknown");
  return { ok: false, error: "generic" };
}

// The Owner accepts the current referral terms for the company. Nothing new
// is earned, and there is no link to share, until this is done.
export async function acceptReferralTermsAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const auth = await getAuth();
  if (!auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs) return { ok: false, error: "notAllowed" };
  const org = form.get("org");
  if (!isUuid(org)) return { ok: false, error: "badInput" };
  if (form.get("accept") !== "on") return { ok: false, error: "terms" };
  const db = await signedCaller(auth);
  // The version comes from the page they read, so a page left open while the
  // terms changed is refused ("read them again").
  const { error } = await db.rpc("referral_accept_terms", { p_org: org, p_version: form.get("version"), p_user_agent: db.userAgent });
  if (error?.code === "22023") return { ok: false, error: "termsChanged" };
  if (error?.code === "23514") return { ok: false, error: "customersOnly" };
  if (error) return fromDb(error.code);
  refresh();
  return { ok: true };
}

// Renames the company's referral code (the old one keeps working).
export async function renameCodeAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const supabase = await client();
  if (!supabase) return { ok: false, error: "notAllowed" };
  const org = form.get("org");
  const code = parseCode(form.get("code"));
  if (!isUuid(org) || !code) return { ok: false, error: "badInput" };
  const { data, error } = await supabase.rpc("referral_rename_code", { p_org: org, p_code: code });
  if (error) return fromDb(error.code);
  if (data === "taken") return { ok: false, error: "taken" };
  refresh();
  return { ok: true };
}

// Registers a lead by hand: saved "in review"; the team is alerted.
export async function registerLeadAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const supabase = await client();
  if (!supabase) return { ok: false, error: "notAllowed" };
  const org = form.get("org");
  const text = (name: string, max: number) => {
    const v = form.get(name);
    return typeof v === "string" && v.trim().length <= max ? v.trim() : null;
  };
  const name = text("name", 120);
  const company = text("company", 200);
  const note = text("note", 1000);
  const email = parseEmail(form.get("email"));
  if (!isUuid(org) || !name || !company || !email || note === null) return { ok: false, error: "badInput" };
  const { error } = await supabase.rpc("referral_register_lead", {
    p_org: org, p_name: name, p_company: company, p_email: email, p_note: note || null,
  });
  if (error) return fromDb(error.code);
  alertAfter({ type: "referralLeadRegistered" });
  refresh();
  return { ok: true };
}
