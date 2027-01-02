"use server";
// Server actions for closing an account and for the team's Program tab.
//
//   Account holder (the company's Owner, or the partner):
//     closeAccountAction    confirms the warning about unused credit
//   Team (rewards.manage, superadmins; "mark done" also affiliates.manage):
//     reverseRewardAction   takes one reward back, with a reason
//     teamCloseAction       MioDio closes an account, with a reason
//     closingDoneAction     the rest of a closing is finished
//     endProgramAction      ends a program (60-day notices follow)
// The database checks every right again. Words: "referrals.errors".
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { alertAfter } from "@/lib/alerts/dispatch";
import { isUuid } from "@/lib/billing/queries";
import { signedCaller } from "@/lib/supabase/signed-call";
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
  const { error } = await db.rpc("account_close_confirm", {
    p_kind: kind, p_org: kind === "client" ? org : null, p_balance_shown: balance, p_user_agent: db.userAgent,
  });
  if (error) return fromDb(error.code, "account close");
  alertAfter({ type: "accountClosing" });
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
