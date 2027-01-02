"use server";
// Server actions for data retention: the superadmin's changes on
// /team/data-retention (period, hold, pause, early deletion, run now) and
// the company export (an Owner on /files, or the team).
//
// How every action works (the same pattern as src/lib/ai/actions.ts):
//   1. Read and check the form.
//   2. Call the database through the signed-in person's own session, so
//      it checks retention.manage (or data.export), the fresh two-factor
//      check, and writes THEIR name in the audit log.
//   3. Go back to the page with a short message key (?ok=... or ?error=...).
// When the authenticator code is older than 5 minutes, the person is sent
// to the code page and comes straight back (?next=).
import { after } from "next/server";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { VERIFY_2FA } from "@/lib/auth/route-for";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/approvals/queries";
import { notify } from "@/lib/notifications/notify";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { retentionDeps } from "./deps";
import { runRetention } from "./job";
import { saveExport, type ExportDb } from "./export";
import { isRetentionClass, parseDays, RETENTION_ERROR_KEYS, RETENTION_OK_KEYS,
  type RetentionErrorKey, type RetentionOkKey } from "./notices";

const PAGE = "/team/data-retention";
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const t = createTranslator({ locale: "en", messages, namespace: "retention.alerts" });

// Goes back to a page with a message. redirect() ends the action here.
function back(page: string, notice: { ok?: RetentionOkKey; error?: RetentionErrorKey }): never {
  const query = new URLSearchParams();
  if (notice.ok && RETENTION_OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && RETENTION_ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  const [path, hash] = page.split("#");
  redirect(`${path}${query.size ? `?${query}` : ""}${hash ? `#${hash}` : ""}`);
}

// A database refusal: the code page for a stale code, else a message key.
function refused(error: { code?: string; message?: string; hint?: string }, page = PAGE): never {
  if (/fresh two-factor/i.test(error.message ?? "")) redirect(`${VERIFY_2FA}?next=${encodeURIComponent(page)}`);
  if (error.hint === "rate_limited") back(page, { error: "rateLimited" });
  if (error.code === "42501") back(page, { error: "notAllowed" });
  if (error.code === "23514" || error.code === "P0002" || error.code?.startsWith("22")) back(page, { error: "invalid" });
  back(page, { error: "generic" });
}

// One superadmin action through the person's own session.
async function act(fn: string, args: Record<string, unknown>, ok: RetentionOkKey): Promise<never> {
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc(fn, args);
  if (error) refused(error);
  back(PAGE, { ok });
}

// Changes how long one kind of data is kept. Every superadmin is alerted
// (after the answer, so the person never waits). Form: class, days.
export async function setPeriodAction(form: FormData): Promise<void> {
  const cls = text(form, "class");
  const days = parseDays(text(form, "days"));
  if (!isRetentionClass(cls) || days === null) back(PAGE, { error: "invalid" });
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("retention_set_period", { p_class: cls, p_days: days });
  if (error) refused(error);
  after(async () => {
    try {
      const admin = createAdminClient();
      const { data } = await admin.rpc("retention_alert_recipients");
      for (const { user_id } of (data ?? []) as { user_id: string }[]) {
        await notify(user_id, "security", { title: t("periodChanged.title"), body: t("periodChanged.body"), link: PAGE });
      }
    } catch {
      console.error("retention period alert failed");
    }
  });
  back(PAGE, { ok: "periodSaved" });
}

// Puts a client on hold. Form: org, reason.
export async function setHoldAction(form: FormData): Promise<void> {
  const org = text(form, "org");
  const reason = text(form, "reason");
  if (!isUuid(org) || reason.length < 5 || reason.length > 500) back(PAGE, { error: "invalid" });
  await act("retention_set_hold", { p_org: org, p_reason: reason }, "holdSet");
}

// Puts a referrer (a partner, or a client company's referral program) on
// hold: its referral records, payouts and W-9s are not deleted. Form:
// referrer, reason.
export async function setReferrerHoldAction(form: FormData): Promise<void> {
  const referrer = text(form, "referrer");
  const reason = text(form, "reason");
  if (!isUuid(referrer) || reason.length < 5 || reason.length > 500) back(PAGE, { error: "invalid" });
  await act("retention_set_referrer_hold", { p_referrer: referrer, p_reason: reason }, "holdSet");
}

// Lifts a hold. Form: org (a company's hold) or referrer (a referrer's).
export async function liftHoldAction(form: FormData): Promise<void> {
  const org = text(form, "org");
  const referrer = text(form, "referrer");
  if (isUuid(referrer)) await act("retention_lift_referrer_hold", { p_referrer: referrer }, "holdLifted");
  if (!isUuid(org)) back(PAGE, { error: "invalid" });
  await act("retention_lift_hold", { p_org: org }, "holdLifted");
}

// Pauses or resumes all deletion. Form: paused ("true" or "false").
export async function setPausedAction(form: FormData): Promise<void> {
  const paused = text(form, "paused") === "true";
  await act("retention_set_paused", { p_paused: paused }, paused ? "paused" : "resumed");
}

// Switches the clean-up of website chats with no account on or off.
// The page shows how many would be deleted first. Form: on ("true" or "false").
export async function setChatCleanupAction(form: FormData): Promise<void> {
  const on = text(form, "on") === "true";
  await act("retention_set_chat_cleanup", { p_on: on }, on ? "chatCleanupOn" : "chatCleanupOff");
}

// Early deletion at a client's request. Form: org, on (YYYY-MM-DD).
export async function requestEarlyAction(form: FormData): Promise<void> {
  const org = text(form, "org");
  const on = text(form, "on");
  if (!isUuid(org) || !/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(on))) back(PAGE, { error: "invalid" });
  await act("retention_request_early", { p_org: org, p_on: on }, "earlySet");
}

// Saves the day MioDio's own tax return for one year was filed. Records of
// clients whose last payment was in that year wait for this date: with no
// date they are never deleted. An empty date removes it again (a typing
// mistake). Form: year (YYYY), on (YYYY-MM-DD, or empty to remove).
export async function setTaxFilingAction(form: FormData): Promise<void> {
  const year = text(form, "year");
  const on = text(form, "on");
  const goodDay = on === "" || (/^\d{4}-\d{2}-\d{2}$/.test(on) && !Number.isNaN(Date.parse(on)));
  if (!/^\d{4}$/.test(year) || !goodDay) back(PAGE, { error: "invalid" });
  await act("retention_set_tax_filing", { p_year: Number(year), p_filed_on: on || null }, on ? "filingSaved" : "filingRemoved");
}

// Runs the job now (the same run as the nightly one). The database checks
// retention.manage and the fresh code first; the run itself uses the
// server's key.
export async function runNowAction(): Promise<void> {
  const { supabase, claims } = await getAuth();
  const { error } = await supabase.rpc("retention_check_manage");
  if (error) refused(error);
  let deps;
  try {
    deps = retentionDeps();
  } catch {
    back(PAGE, { error: "notConfigured" });
  }
  const summary = await runRetention(deps, { trigger: "manual", startedBy: (claims?.sub as string | undefined) ?? null });
  back(PAGE, { ok: summary.status === "failed" ? "runFailed" : "runDone" });
}

// Builds an export of one company's data. The database checks data.export
// and the limit of 3 a day, and writes the audit entry; the server then
// reads the rows with its own key and stores the file. Form: org, back
// ("/files" for a client's Owner, the team page otherwise).
export async function startExportAction(form: FormData): Promise<void> {
  const org = text(form, "org");
  const page = text(form, "back") === "/files" ? "/files#export" : `${PAGE}#export`;
  if (!isUuid(org)) back(page, { error: "invalid" });
  const { supabase } = await getAuth();
  const { data: exportId, error } = await supabase.rpc("data_export_start", { p_org: org });
  if (error || typeof exportId !== "string") refused(error ?? {}, page);
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    back(page, { error: "notConfigured" });
  }
  const ready = await saveExport(admin as unknown as ExportDb, exportId, org);
  back(page, ready ? { ok: "exportReady" } : { error: "exportFailed" });
}
