"use server";
// Server actions for the alerts page: open one alert (marks it read, then
// goes to its page), mark one read, and mark all read. They run with the
// person's own sign-in, so row-level security lets them change only their
// own alerts, and only the "read" time (migration 20261208000900). Nothing
// changes while a superadmin views as a client (the database refuses).
//
// The page to come back to is chosen here from a fixed pair ("/alerts" for
// clients, "/team/alerts" for the team), never taken from the form.
import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth } from "../auth/session";
import { isUuid } from "../approvals/queries";

const backTo = (form: FormData) => (form.get("area") === "team" ? "/team/alerts" : "/alerts");

// Marks alerts read: one (id) or every unread one (id null).
async function markRead(id: string | null): Promise<boolean> {
  const { supabase, claims } = await getAuth();
  const me = claims?.sub as string | undefined;
  if (!me) return false;
  let update = supabase.from("notifications").update({ read_at: new Date().toISOString() })
    .eq("user_id", me).is("read_at", null);
  if (id) update = update.eq("id", id);
  const { error } = await update;
  return !error;
}

// Open: mark it read and go to its page. The link comes from the alert in
// the database (always a page inside the portal, by the table's own rule).
export async function openAlert(form: FormData) {
  const id = String(form.get("id") ?? "");
  const back = backTo(form);
  if (!isUuid(id)) redirect(back);
  const { supabase } = await getAuth();
  const { data } = await supabase.from("notifications").select("link").eq("id", id).maybeSingle();
  const link = (data as { link: string | null } | null)?.link;
  // Even if marking read fails (viewing as a client), still open the page.
  await markRead(id);
  // The bell lives in the shared layout, which a move between pages keeps
  // as it was: this makes the next page draw the layout (and its count) again.
  revalidatePath("/", "layout");
  redirect(link && /^\/([^/\\]|$)/.test(link) ? link : back);
}

export async function markAlertRead(form: FormData) {
  const id = String(form.get("id") ?? "");
  if (!isUuid(id) || !(await markRead(id))) redirect(`${backTo(form)}?error=mark`);
  refresh();
}

export async function markAllAlertsRead(form: FormData) {
  if (!(await markRead(null))) redirect(`${backTo(form)}?error=mark`);
  refresh();
}
