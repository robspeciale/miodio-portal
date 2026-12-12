"use server";
// Server actions for Team > Content > Newsletter.
//
//   saveDraft / deleteDraft   content.manage writes drafts through their own
//                             session (the database refuses anyone else, and
//                             any change to a sent newsletter).
//   sendIssue                 content.manage only, checked here first; then
//                             the server sends (src/lib/newsletter/send.ts)
//                             with its own key, because sending reads every
//                             address on the list.
//   markUnsubscribed          content.manage, for someone who asked by email.
//   saveSettings              settings.manage (admins): from address, reply-to
//                             and the mailing address.
// Each one goes back to the page with a short message key (?ok= / ?error=).
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/approvals/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { portalUrl } from "@/lib/email/templates/layout";
import { errorFor, withNotice, type ErrorKey } from "@/lib/toolkit/notices";
import { sendNewsletter } from "./send";
import { readSettingsForm } from "./settings";

const PAGE = "/team/content/newsletter";
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

async function mustManageContent() {
  if (!(await can("content.manage"))) redirect(withNotice(PAGE, { error: "notAllowed" }));
}

// New draft (no id) or changes to a draft. "preview" opens it in the
// preview panel afterwards.
export async function saveDraft(form: FormData) {
  await mustManageContent();
  const id = text(form, "id");
  const subject = text(form, "subject");
  const body = String(form.get("body") ?? "").replace(/\r\n?/g, "\n").trim();
  if ((id && !isUuid(id)) || !subject || subject.length > 200 || /[\r\n]/.test(subject) || !body || body.length > 50000) {
    redirect(withNotice(PAGE, { error: "invalid" }));
  }
  const { supabase } = await getAuth();
  const result = id
    ? await supabase.from("newsletter_issues").update({ subject, body }).eq("id", id).select("id").maybeSingle()
    : await supabase.from("newsletter_issues").insert({ subject, body }).select("id").single();
  if (result.error || !result.data) redirect(withNotice(PAGE, { error: errorFor(result.error) }));
  redirect(`${withNotice(PAGE, { ok: "draftSaved" })}&issue=${result.data.id}`);
}

export async function deleteDraft(form: FormData) {
  await mustManageContent();
  const id = text(form, "id");
  if (!isUuid(id)) redirect(withNotice(PAGE, { error: "invalid" }));
  const { supabase } = await getAuth();
  const { error } = await supabase.from("newsletter_issues").delete().eq("id", id).eq("status", "draft");
  redirect(withNotice(PAGE, error ? { error: errorFor(error) } : { ok: "draftDeleted" }));
}

export async function sendIssue(form: FormData) {
  await mustManageContent();
  const id = text(form, "id");
  // The person must type SEND: sending reaches every subscriber and cannot be undone.
  if (!isUuid(id) || text(form, "confirm") !== "SEND") redirect(withNotice(PAGE, { error: "invalid" }));
  const { claims } = await getAuth();
  const userId = claims?.sub as string | undefined;
  if (!userId) redirect(withNotice(PAGE, { error: "notAllowed" }));
  if (!process.env.SUPABASE_SECRET_KEY) redirect(withNotice(PAGE, { error: "notConfigured" }));

  let error: ErrorKey | null = null;
  try {
    const outcome = await sendNewsletter(id, userId, {
      db: createAdminClient(),
      fetchFn: fetch,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      env: process.env,
      portalUrl,
    });
    if (outcome.result === "failed") error = "sendFailed";
    else if (outcome.result !== "sent") error = outcome.result;
  } catch {
    error = "sendFailed";
  }
  redirect(withNotice(PAGE, error ? { error } : { ok: "sent" }));
}

export async function markUnsubscribed(form: FormData) {
  await mustManageContent();
  const id = text(form, "id");
  if (!isUuid(id)) redirect(withNotice(PAGE, { error: "invalid" }));
  const { supabase } = await getAuth();
  // The database cuts the row down (retention rule) and logs the change.
  const { error } = await supabase.from("subscribers").update({ status: "unsubscribed" }).eq("id", id).eq("status", "subscribed");
  redirect(withNotice(PAGE, error ? { error: errorFor(error) } : { ok: "unsubscribed" }));
}

export async function saveSettings(form: FormData) {
  if (!(await can("settings.manage"))) redirect(withNotice(PAGE, { error: "notAllowed" }));
  const value = readSettingsForm(form);
  if (!value) redirect(withNotice(PAGE, { error: "invalid" }));
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("settings").update({ value }).eq("key", "newsletter").select("key");
  if (error || !data?.length) redirect(withNotice(PAGE, { error: error ? errorFor(error) : "notAllowed" }));
  redirect(withNotice(PAGE, { ok: "settingsSaved" }));
}
