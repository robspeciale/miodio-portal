"use server";
// Server actions for closing an account and for the team's Program tab.
//
//   Account holder (the company's Owner, or the partner):
//     closeAccountAction    confirms the warning about unused credit
//     askNeverReuseAction   asks that nobody else ever gets one of their codes
//   Team (rewards.manage, superadmins; "mark done" and dropped
//   codes also affiliates.manage):
//     reverseRewardAction   takes one reward back, with a reason
//     teamCloseAction       MioDio closes an account, with a reason
//     closingDoneAction     the rest of a closing is finished
//     endProgramAction      ends a program (60-day notices follow)
//     decideCodeAction      releases a dropped code, or keeps it blocked
//     answerRequestAction   approves or denies a "never reuse" request
//     reviewCodeAction      approves or denies a chosen code that looks like a name or brand
//     removeCodeAction      takes any code away, or changes it
// The database checks every right again. Words: "referrals.errors".
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { alertAfter } from "@/lib/alerts/dispatch";
import { isUuid } from "@/lib/billing/queries";
import { signedCaller } from "@/lib/supabase/signed-call";
import { GROUNDS, parseCode } from "./code";
import { codeEmailAfter } from "./code-email";
import type { ClosePreview } from "./program-queries";
import type { ReferralErrorKey, ReferralResult } from "./actions";

const fail = (error: ReferralErrorKey): ReferralResult => ({ ok: false, error });

function fromDb(code: string | undefined, what: string): ReferralResult {
  if (code === "42501") return fail("notAllowed");
  if (code === "22023") return fail("reason");
  if (code === "P0002") return fail("notFound");
  if (code === "23505") return fail("already");
  if (code === "40001") return fail("balanceChanged");
  if (code === "23514") return fail("inPayout");
  console.error(`${what} failed`, code ?? "unknown");
  return fail("generic");
}

// A team member after two-factor, not viewing as a client.
async function staff() {
  const auth = await getAuth();
  if (!auth.state.signedIn || !auth.state.staffRole || auth.state.aal !== "aal2" || auth.state.viewingAs) return null;
  return auth.supabase;
}
const words = (form: FormData, name: string) => String(form.get(name) ?? "").trim().slice(0, 1000);

// The separate confirmation the terms ask for. The balance they were shown
// goes along: if it changed meanwhile, nothing closes and they look again.
export async function closeAccountAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const auth = await getAuth();
  if (!auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs) return fail("notAllowed");
  const kind = form.get("kind");
  const org = form.get("org");
  const balance = Number(form.get("balance"));
  if ((kind !== "client" && kind !== "partner") || (kind === "client" && !isUuid(org)) || !Number.isInteger(balance)) return fail("badInput");
  if (form.get("confirm") !== "on") return fail("badInput");
  const db = await signedCaller(auth);
  const target = { p_kind: kind, p_org: kind === "client" ? org : null };
  // The words about their referral code, for the confirmation email.
  const { data: preview } = await db.rpc("account_close_preview", target);
  const { error } = await db.rpc("account_close_confirm", {
    ...target, p_balance_shown: balance, p_user_agent: db.userAgent,
  });
  if (error) return fromDb(error.code, "account close");
  alertAfter({ type: "accountClosing" });
  const notice = (preview as ClosePreview | null)?.code_notice;
  if (notice) codeEmailAfter(auth.email, String(auth.claims?.sub), { change: "left", notice });
  refresh();
  return { ok: true };
}

export async function reverseRewardAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const earning = form.get("earning");
  const note = words(form, "note");
  if (!isUuid(earning)) return fail("badInput");
  if (!note) return fail("reason");
  const { error } = await db.rpc("reward_reverse", { p_earning: earning, p_reason: form.get("reason"), p_note: note });
  if (error) return fromDb(error.code, "reward reverse");
  refresh();
  return { ok: true };
}

// account: "client:<company id>" or "partner:<referrer id>".
export async function teamCloseAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const [kind, id] = String(form.get("account") ?? "").split(":");
  const note = words(form, "note");
  if ((kind !== "client" && kind !== "partner") || !isUuid(id) || form.get("confirm") !== "on") return fail("badInput");
  if (!note) return fail("reason");
  const { error } = await db.rpc("account_close_by_team", { p_kind: kind, p_id: id, p_reason: form.get("reason"), p_note: note });
  if (error) return fromDb(error.code, "team close");
  refresh();
  return { ok: true };
}

export async function closingDoneAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const closing = form.get("closing");
  if (!isUuid(closing)) return fail("badInput");
  const { error } = await db.rpc("account_closing_done", { p_closing: closing });
  if (error) return fromDb(error.code, "closing done");
  refresh();
  return { ok: true };
}

// Ending a program can't be undone here, so the word END must be typed.
export async function endProgramAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const type = form.get("type");
  if ((type !== "partner" && type !== "client") || form.get("typed") !== "END") return fail("badInput");
  const { error } = await db.rpc("program_end", { p_type: type, p_note: words(form, "note") || null });
  if (error) return fromDb(error.code, "program end");
  refresh();
  return { ok: true };
}

// A dropped referral code: let someone else take it, or keep it blocked. To
// release one, the person ticks that it is not anyone's name.
export async function decideCodeAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const code = parseCode(form.get("code"));
  const reuse = form.get("reuse");
  if (!code || (reuse !== "released" && reuse !== "blocked") || (reuse === "released" && form.get("general") !== "on")) return fail("badInput");
  const { error } = await db.rpc("referral_code_decide", { p_code: code, p_reuse: reuse });
  if (error) return fromDb(error.code, "code decide");
  refresh();
  return { ok: true };
}

// The code's owner (a partner, or a customer's company in "org") asks that
// nobody else ever gets it, because it is their name or their business's name.
export async function askNeverReuseAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const auth = await getAuth();
  if (!auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs) return fail("notAllowed");
  const code = parseCode(form.get("code")), org = form.get("org");
  const grounds = GROUNDS.filter((g) => form.getAll("ground").includes(g));
  if (!code || (org !== null && !isUuid(org))) return fail("badInput");
  if (grounds.length === 0) return fail("pickReason");
  const { error } = await auth.supabase.rpc("referral_code_request", { p_code: code, p_org: org, p_grounds: grounds, p_details: words(form, "details") || null });
  if (error?.code === "23505") return fail("alreadyAsked");
  if (error) return fromDb(error.code, "code request");
  alertAfter({ type: "codeRequest" });
  refresh();
  return { ok: true };
}

// Approving is for good, and only for a person's or a business's name: the
// team member ticks that they checked it. A denial needs a short reason; the
// person who asked gets it by email.
export async function answerRequestAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const id = form.get("request"), approve = form.get("answer") === "approve", reason = words(form, "reason").slice(0, 500);
  if (!isUuid(id) || (approve && form.get("checked") !== "on")) return fail("badInput");
  const { data, error } = await db.rpc("referral_code_request_decide", { p_id: id, p_approve: approve, p_answer: reason || null });
  if (error) return fromDb(error.code, "code request answer");
  const { code, email, user_id } = data as { code: string; email: string | null; user_id: string | null };
  if (email) codeEmailAfter(email, String(user_id), approve ? { change: "approved", code } : { change: "denied", code, answer: reason });
  refresh();
  return { ok: true };
}

// A code someone chose that looks like a name or a brand: approve it (they own
// the name; the code then works), or deny it with a short reason.
export async function reviewCodeAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const id = Number(form.get("request")), approve = form.get("answer") === "approve", reason = words(form, "reason").slice(0, 500);
  if (!Number.isSafeInteger(id) || (approve && form.get("checked") !== "on")) return fail("badInput");
  const { data, error } = await db.rpc("referral_code_review", { p_id: id, p_approve: approve, p_answer: reason || null });
  if (error) return fromDb(error.code, "code review");
  const { code, old, notice, emails } = data as { code: string; old: string | null; notice: string; emails: string[] };
  for (const to of emails) codeEmailAfter(to, `review-${id}-${emails.indexOf(to)}`, approve ? { change: "chosen", code, old, notice } : { change: "refused", code, answer: reason });
  refresh();
  return { ok: true };
}

// The team may take any code away at any time (Partner Terms 8.5, Referral
// Terms 7.3). The person gets the new code typed here, or one made by the
// portal, and an email with the reason.
export async function removeCodeAction(_prev: ReferralResult | null, form: FormData): Promise<ReferralResult> {
  const db = await staff();
  if (!db) return fail("notAllowed");
  const code = parseCode(form.get("code")), next = words(form, "next"), reason = words(form, "reason").slice(0, 500);
  if (!code || (next && !parseCode(next))) return fail("badInput");
  const { data, error } = await db.rpc("referral_code_remove", { p_code: code, p_new: next || null, p_reason: reason });
  if (error?.code === "23505") return fail("taken");
  if (error?.code === "P0002") return fail("noCode");
  if (error) return fromDb(error.code, "code remove");
  const done = data as { code: string; new: string | null; emails: string[] };
  for (const to of done.emails) {
    codeEmailAfter(to, `removed-${done.code}-${done.emails.indexOf(to)}`, { change: "removed", code: done.code, now: done.new, answer: reason });
  }
  refresh();
  return { ok: true };
}
