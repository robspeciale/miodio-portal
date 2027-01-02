"use server";
// Choosing a referral code, for partners (/partner) and for customers who
// refer others (/refer). Both run as the signed-in person; the database
// decides who may do it and which codes are free
// (supabase/migrations/20270102162000_referral_codes.sql).
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { signedCaller } from "@/lib/supabase/signed-call";
import { isUuid } from "@/lib/billing/queries";
import { alertAfter } from "@/lib/alerts/dispatch";
import { codeEmailAfter } from "./code-email";
import { CODE_PATTERN, parseCode, type CodeCheck } from "./code";

// A signed-in client or partner (not the team, not viewing as a client).
async function person() {
  const auth = await getAuth();
  return !auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs ? null : auth;
}

// What the screen shows while someone types. Null when the check failed;
// saving checks again, so a failed check never lets a taken code through.
// org: the customer's company, or null for a partner.
export async function checkCodeAction(code: string, org: string | null): Promise<CodeCheck | null> {
  const auth = await person();
  if (!auth || typeof code !== "string" || !CODE_PATTERN.test(code) || (org !== null && !isUuid(org))) return null;
  const { data, error } = await auth.supabase.rpc("referral_check_code", { p_code: code, p_org: org });
  if (error) console.error("code check failed", error.code ?? "unknown");
  return error ? null : data as CodeCheck;
}

// review: the code looks like a name or a brand. It waits for the team, and the
// code they have now stays.
export type SaveCodeResult = { ok: true; code: string; review?: boolean } | { ok: false; error: "taken" | "blocked" | "limit" | "invalid" | "notice" | "noticeChanged" | "generic" };

export async function saveCodeAction(_prev: SaveCodeResult | null, form: FormData): Promise<SaveCodeResult> {
  const auth = await person();
  const code = parseCode(form.get("code"));
  const org = form.get("org");
  if (!code) return { ok: false, error: "invalid" };
  if (form.get("accept") !== "on" || form.get("confirm") !== "on") return { ok: false, error: "notice" };
  if (!auth || (org !== null && !isUuid(org))) return { ok: false, error: "generic" };
  // The notice comes from the screen they read: a page left open while the
  // words changed is refused. It is saved with their address, as proof.
  const db = await signedCaller(auth);
  const said = { p_code: code, p_notice: form.get("notice"), p_promise: form.get("promise"), p_user_agent: db.userAgent };
  const { data, error } = org === null ? await db.rpc("partner_rename_code", said) : await db.rpc("referral_rename_code", { p_org: org, ...said });
  if (error?.code === "22023") return { ok: false, error: "noticeChanged" };
  if (error) {
    console.error("code save failed", error.code ?? "unknown");
    return { ok: false, error: "generic" };
  }
  if (data === "taken" || data === "blocked" || data === "limit") return { ok: false, error: data };
  if (data === "review") {
    alertAfter({ type: "codeRequest" });
    refresh();
    return { ok: true, code, review: true };
  }
  // "old" only goes into the email to this same person, so it is not checked
  // further than its shape.
  const old = parseCode(form.get("old"));
  if (old && old !== code) codeEmailAfter(auth.email, String(auth.claims?.sub), { change: "code", old, code, notice: String(said.p_notice) });
  refresh();
  return { ok: true, code };
}
