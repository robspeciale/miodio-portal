"use server";
// Server actions for the partner program and cash payouts.
//
//   Partner (clients are paid in account credit, with nothing to choose):
//     applyAction           a signed-in person applies to be a partner
//     partnerRenameAction   the partner renames their code
//     partnerRegisterAction the partner registers a lead by hand
//     partnerAcceptTermsAction  accepts the current partner terms
//     chooseRewardAction    cash or credit, for one reward
//     notUsPersonAction     not a U.S. person: credit only
//     payoutMethodAction    standard or instant transfer
//     taxFormAction         signs a W-9 (the tax ID is sealed first)
//   Team:
//     reviewApplicationAction  approve / decline (affiliates.manage)
//     partnerStatusAction      pause / remove / activate (affiliates.manage)
//     approvePayoutAction      approve and send (payouts.approve)
//     holdPayoutAction         hold with a reason (payouts.approve)
//
// Every step is also checked by its database function (migration
// 20261213105000): these actions only turn the answers into error keys
// whose words are in messages/en.json "partners.errors". Nothing here runs
// while a superadmin is viewing as a client.
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { alertAfter } from "@/lib/alerts/dispatch";
import { isUuid } from "@/lib/billing/queries";
import { parseCode, parseEmail } from "@/lib/referrals/code";
import { createAdminClient } from "@/lib/supabase/admin";
import { signedCaller } from "@/lib/supabase/signed-call";
import { sendEmail } from "@/lib/email/resend";
import type { RpcClient } from "@/lib/vault/service";
import { approvedEmail } from "./emails";
import { saveTaxForm } from "./tax-forms";
import { PARTNER_TERMS_VERSION, parseApplicationFields, parseW9 } from "./validate";
import { payoutDeps } from "./store";
import { sendOnePayout } from "./run";

export type PartnerErrorKey =
  | "notAllowed" | "badInput" | "taken" | "self" | "tooMany" | "notFound" | "reason" | "already"
  | "confirmEmail" | "terms" | "termsChanged" | "needW9" | "rewardLocked" | "notConfigured" | "vault" | "generic";
export type PartnerResult = { ok: true } | { ok: false; error: PartnerErrorKey };

const fail = (error: PartnerErrorKey): PartnerResult => ({ ok: false, error });

// A signed-in person who is not on the team and not viewing as someone.
async function person() {
  const auth = await getAuth();
  if (!auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs) return null;
  return auth;
}

// A team member after two-factor, not viewing as a client.
async function staff() {
  const auth = await getAuth();
  if (!auth.state.signedIn || !auth.state.staffRole || auth.state.aal !== "aal2" || auth.state.viewingAs) return null;
  return auth.supabase;
}

// Database errors a person can do something about.
function fromDb(code: string | undefined, what: string): PartnerResult {
  if (code === "42501") return fail("notAllowed");
  if (code === "22023") return fail("badInput");
  if (code === "23514") return fail("self");
  if (code === "23505") return fail("already");
  if (code === "54000") return fail("tooMany");
  if (code === "P0002") return fail("notFound");
  console.error(`${what} failed`, code ?? "unknown");
  return fail("generic");
}

const text = (form: FormData, name: string, max: number) => {
  const v = form.get(name);
  return typeof v === "string" && v.trim().length <= max ? v.trim() : null;
};

// ---------------------------------------------------------------------
// Partner side
// ---------------------------------------------------------------------

// Applies to the partner program. The terms checkbox is required; the
// version accepted is stored with the application.
export async function applyAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  if (form.get("accept") !== "on") return fail("terms");
  const input = parseApplicationFields((k) => form.get(k));
  if (!input) return fail("badInput");
  const db = await signedCaller(auth);
  const { error } = await db.rpc("partner_apply", {
    p_name: input.name, p_brand: input.brand, p_website: input.website, p_promotion: input.promotion,
    p_terms_version: form.get("version"), p_user_agent: db.userAgent,
  });
  if (error?.code === "42501") return fail("confirmEmail");
  if (error?.code === "22023" && form.get("version") !== PARTNER_TERMS_VERSION) return fail("termsChanged");
  if (error) return fromDb(error.code, "partner apply");
  alertAfter({ type: "partnerApplied" });
  refresh();
  return { ok: true };
}

export async function partnerRenameAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  const code = parseCode(form.get("code"));
  if (!code) return fail("badInput");
  const { data, error } = await auth.supabase.rpc("partner_rename_code", { p_code: code });
  if (error) return fromDb(error.code, "partner rename");
  if (data === "taken") return fail("taken");
  refresh();
  return { ok: true };
}

// Registers a lead by hand: saved "in review"; the team is alerted.
export async function partnerRegisterAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  const name = text(form, "name", 120);
  const company = text(form, "company", 200);
  const note = text(form, "note", 1000);
  const email = parseEmail(form.get("email"));
  if (!name || !company || !email || note === null) return fail("badInput");
  const { error } = await auth.supabase.rpc("partner_register_lead", {
    p_name: name, p_company: company, p_email: email, p_note: note || null,
  });
  if (error) return fromDb(error.code, "partner register lead");
  alertAfter({ type: "referralLeadRegistered" });
  refresh();
  return { ok: true };
}

// Accepts the current partner terms (after they changed, or for partners who
// joined before these terms). Nothing new is earned until this is done.
export async function partnerAcceptTermsAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  if (form.get("accept") !== "on") return fail("terms");
  const db = await signedCaller(auth);
  // The version comes from the page they read, so a page left open while the
  // terms changed is refused ("read them again").
  const { error } = await db.rpc("partner_accept_terms", { p_version: form.get("version"), p_user_agent: db.userAgent });
  if (error?.code === "22023") return fail("termsChanged");
  if (error) return fromDb(error.code, "partner terms");
  refresh();
  return { ok: true };
}

// Cash or credit for ONE reward. Credit is final once it is added.
export async function chooseRewardAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  const earning = form.get("earning");
  const choice = form.get("form");
  if (!isUuid(earning) || (choice !== "credit" && choice !== "cash")) return fail("badInput");
  const { error } = await auth.supabase.rpc("partner_choose_reward", { p_earning: earning, p_form: choice });
  if (error?.code === "23514") return fail("needW9");
  if (error?.code === "P0002") return fail("rewardLocked");
  if (error) return fromDb(error.code, "reward choice");
  refresh();
  return { ok: true };
}

// "I am not a U.S. person": every reward becomes MioDio credit.
export async function notUsPersonAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  if (form.get("confirm") !== "on") return fail("badInput");
  const { error } = await auth.supabase.rpc("partner_not_us_person");
  if (error) return fromDb(error.code, "partner not us");
  refresh();
  return { ok: true };
}

// Standard (free) or instant transfer, once a W-9 is on file.
export async function payoutMethodAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  const { error } = await auth.supabase.rpc("partner_set_payout_method", { p_method: form.get("method") });
  if (error) return fromDb(error.code, "payout method");
  refresh();
  return { ok: true };
}

// Signs a W-9. The tax ID is sealed with the vault's public key before it
// leaves this server process; the database stores the sealed bytes and the
// last 4 digits, and takes the signer's address from the signed IP header.
export async function taxFormAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const auth = await person();
  if (!auth) return fail("notAllowed");
  const referrer = form.get("referrer");
  const input = parseW9((k) => form.get(k));
  if (!isUuid(referrer) || !input) return fail("badInput");

  // The person's own client, with the signed client address on the call.
  const db: RpcClient = await signedCaller(auth);
  const result = await saveTaxForm(db, createAdminClient(), referrer, input);
  if (result.ok) refresh();
  return result;
}

// ---------------------------------------------------------------------
// Team side
// ---------------------------------------------------------------------

// Approve or decline an application. On approval the applicant gets a
// welcome email with their code (they sign in with the same address).
export async function reviewApplicationAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const app = form.get("app");
  const decision = form.get("decision");
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (!isUuid(app) || (decision !== "approve" && decision !== "decline")) return fail("badInput");
  if (decision === "decline" && !reason) return fail("reason");
  const { data: row } = await db.from("partner_applications").select("email").eq("id", app).maybeSingle();
  const { data, error } = await db.rpc("partner_review_application", { p_app: app, p_decision: decision, p_reason: reason || null });
  if (error) return fromDb(error.code, "partner review");
  const answer = data as { result: string; code?: string } | null;
  const email = (row as { email?: string } | null)?.email;
  if (answer?.result === "approved" && answer.code && email) {
    // The email is a courtesy: the partner can also just sign in.
    const sent = await sendEmail(approvedEmail({ to: email, code: answer.code, idempotencyKey: `partner-approved/${app}` }));
    if (sent.status === "failed") console.error("partner welcome email failed");
  }
  refresh();
  return { ok: true };
}

export async function partnerStatusAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const referrer = form.get("referrer");
  const status = form.get("status");
  if (!isUuid(referrer) || (status !== "active" && status !== "paused" && status !== "removed")) return fail("badInput");
  const { error } = await db.rpc("partner_set_status", { p_referrer: referrer, p_status: status });
  if (error) return fromDb(error.code, "partner status");
  refresh();
  return { ok: true };
}

// Approves a waiting (or held) payout, then sends it at once when payouts
// are switched on; otherwise the daily job sends it once they are.
export async function approvePayoutAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const payout = form.get("payout");
  if (!isUuid(payout)) return fail("badInput");
  const { error } = await db.rpc("payout_approve", { p_payout: payout });
  if (error) return fromDb(error.code, "payout approve");
  const deps = payoutDeps();
  if (deps.provider) {
    try {
      await sendOnePayout(payout, deps);
    } catch {
      // Stays "approved": the daily job tries again.
      console.error("payout send after approval failed");
    }
  }
  refresh();
  return { ok: true };
}

export async function holdPayoutAction(_prev: PartnerResult | null, form: FormData): Promise<PartnerResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const payout = form.get("payout");
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (!isUuid(payout)) return fail("badInput");
  if (!reason) return fail("reason");
  const { error } = await db.rpc("payout_hold", { p_payout: payout, p_reason: reason });
  if (error) return fromDb(error.code, "payout hold");
  refresh();
  return { ok: true };
}
