"use server";
// Server actions for the monthly value report:
//   * saveHourlyRate: the company's hourly rate (default $75), from the
//     client's Settings > Alerts page or the team's report page. Needs
//     org.settings (the client Owner, admins, superadmins). Written through
//     the person's own session, so row-level security checks it again and
//     the audit log records THEIR name with the old and new rate.
//   * resendValueReport: the team sends a month's report (again). Staff with
//     results.view for the company (its manager, admins, superadmins).
//
// Each action goes back to a page built here from ids (never from the form),
// with a short result key in the address that the page turns into words.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/team/queries";
import { resendReport } from "./job";
import { reportDeps } from "./store";
import { monthKey, parseMonth, parseRateDollars } from "./math";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Where each form goes back to: the client's alerts page, or the team's
// report page for one company and month.
function backTo(where: string, orgId: string, month: string | null, key: string, value: string): never {
  const query = new URLSearchParams({ [key]: value });
  if (where === "team" && isUuid(orgId)) {
    if (month) query.set("month", month);
    redirect(`/team/clients/${orgId}/report?${query}`);
  }
  redirect(`/account/notifications?${query}`);
}

export async function saveHourlyRate(form: FormData) {
  const orgId = text(form, "org");
  const where = text(form, "from") === "team" ? "team" : "settings";
  const month = parseMonth(text(form, "month"));
  const monthValue = month ? monthKey(month).slice(0, 7) : null;
  const cents = parseRateDollars(text(form, "rate"));
  if (!isUuid(orgId) || cents === null) backTo(where, orgId, monthValue, "rate", "invalid");
  const { supabase, state } = await getAuth();
  if (!state.signedIn) redirect("/sign-in");
  if (state.viewingAs || !(await can("org.settings", orgId))) backTo(where, orgId, monthValue, "rate", "notAllowed");
  const { data, error } = await supabase.from("organizations").update({ hourly_rate_cents: cents }).eq("id", orgId).select("id");
  // No row back: row-level security said no.
  if (error || !data?.length) backTo(where, orgId, monthValue, "rate", "failed");
  backTo(where, orgId, monthValue, "rate", "saved");
}

export async function resendValueReport(form: FormData) {
  const orgId = text(form, "org");
  const month = parseMonth(text(form, "month"));
  if (!isUuid(orgId)) redirect("/team/clients");
  if (!month) backTo("team", orgId, null, "sent", "invalid");
  const monthValue = monthKey(month).slice(0, 7);
  const { supabase, state } = await getAuth();
  if (!state.signedIn) redirect("/sign-in");
  if (!state.staffRole || state.viewingAs || !(await can("results.view", orgId))) {
    backTo("team", orgId, monthValue, "sent", "notAllowed");
  }
  // The audit entry, in the staff member's own name. The database checks
  // their rights again here; a refusal stops the send.
  const audit = await supabase.rpc("value_report_record_resend", { p_org: orgId, p_month: monthKey(month) });
  if (audit.error) backTo("team", orgId, monthValue, "sent", "notAllowed");
  let outcome: string;
  try {
    const result = await resendReport(orgId, month, reportDeps());
    outcome = result.status === "sent" ? "sent" : result.status === "no_runs" ? "noRuns" : "failed";
  } catch {
    console.error("value report send failed");
    outcome = "failed";
  }
  backTo("team", orgId, monthValue, "sent", outcome);
}
