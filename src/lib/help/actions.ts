"use server";
// Server actions for the team's help editor (Content > Help, content.manage).
//
// How every action works (the same pattern as the contract templates):
//   1. Read and check the form (ids must be ids, a slug must be a slug).
//   2. Write through the person's own session, so the database's rules
//      decide: only content.manage (admins and superadmins, after
//      two-factor, never while viewing as a client) may add, change or
//      remove a page. Each change is recorded by the table's audit trigger.
//   3. Go back to the page with a short message key (?ok=... / ?error=...).
//      The page to go back to is always built here from ids, never taken
//      from the form.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { locales } from "@/i18n/request";
import { AUDIENCES, isSlug, isUuid, type Audience } from "./queries";
import { ERROR_KEYS, OK_KEYS, errorFor, type ErrorKey, type OkKey } from "./notices";

const LIST = "/team/content/help";
const editPath = (id: string) => `${LIST}/${id}`;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Goes back to a page with a message. redirect() ends the action here.
function back(path: string, notice: { ok?: OkKey; error?: ErrorKey } = {}): never {
  const query = new URLSearchParams();
  if (notice.ok && OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  redirect(query.size ? `${path}?${query}` : path);
}

// The fields every form sends, checked. Null when anything is off.
function readFields(form: FormData) {
  const slug = text(form, "slug").toLowerCase();
  const title = text(form, "title");
  const language = text(form, "language") || "en";
  const audience = text(form, "audience") as Audience;
  // The body keeps its line breaks and indents (they mean something in Markdown).
  const body = String(form.get("body") ?? "").replace(/\r\n?/g, "\n");
  if (!isSlug(slug) || !title || title.length > 200 || body.length > 50000
      || !(locales as readonly string[]).includes(language) || !AUDIENCES.includes(audience)) return null;
  return { slug, title, language, audience, body };
}

// A new page. It starts as a draft (unpublished) and opens in the editor.
export async function createHelpArticle(form: FormData) {
  const fields = readFields(form);
  if (!fields) back(LIST, { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("help_articles").insert({ ...fields, published: false })
    .select("id").single();
  if (error || !data) back(LIST, { error: errorFor(error) });
  back(editPath(data.id as string), { ok: "created" });
}

// Saves the editor. Saving also clears the "starter" mark: a person has
// now read and owned the page.
export async function saveHelpArticle(form: FormData) {
  const id = text(form, "id");
  if (!isUuid(id)) back(LIST, { error: "invalid" });
  const fields = readFields(form);
  if (!fields) back(editPath(id), { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("help_articles").update({ ...fields, starter: false })
    .eq("id", id).select("id");
  if (error) back(editPath(id), { error: errorFor(error) });
  // No row changed: the rules hid it (not allowed) or it is gone.
  if (!data?.length) back(editPath(id), { error: "notAllowed" });
  back(editPath(id), { ok: "saved" });
}

// Publish or unpublish (form: id, on = "true" | "false").
export async function setHelpPublished(form: FormData) {
  const id = text(form, "id");
  if (!isUuid(id)) back(LIST, { error: "invalid" });
  const on = text(form, "on") === "true";
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("help_articles").update({ published: on }).eq("id", id).select("id");
  if (error) back(editPath(id), { error: errorFor(error) });
  if (!data?.length) back(editPath(id), { error: "notAllowed" });
  back(editPath(id), { ok: on ? "published" : "unpublished" });
}

// Removes a page for good (unpublishing is the gentle option).
export async function deleteHelpArticle(form: FormData) {
  const id = text(form, "id");
  if (!isUuid(id)) back(LIST, { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("help_articles").delete().eq("id", id).select("id");
  if (error) back(editPath(id), { error: errorFor(error) });
  if (!data?.length) back(editPath(id), { error: "notAllowed" });
  back(LIST, { ok: "deleted" });
}
