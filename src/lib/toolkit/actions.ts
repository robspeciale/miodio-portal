"use server";
// Server actions for Team > Content > Toolkit (content.manage).
//
// How each action works (the same pattern as the other team screens):
//   1. Read and check the form strictly (src/lib/toolkit/rules.ts).
//   2. Write through the team member's own session, so the database's rules
//      decide: only content.manage may add, change or retire items, and the
//      audit trigger records every change with who made it.
//   3. Go back to the page with a short message key (?ok= / ?error=).
// "Retire" hides an item everywhere (published = false) but keeps it and
// its click history; "Restore" shows it again.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/approvals/queries";
import { readToolkitForm } from "./rules";
import { errorFor, withNotice } from "./notices";

const PAGE = "/team/content/toolkit";

// Adds a new item (a draft until published) or saves an existing one.
export async function saveToolkitItem(form: FormData) {
  if (!(await can("content.manage"))) redirect(withNotice(PAGE, { error: "notAllowed" }));
  const id = String(form.get("id") ?? "");
  const values = readToolkitForm(form);
  if (!values || (id && !isUuid(id))) redirect(withNotice(PAGE, { error: "invalid" }));
  const publish = form.get("published") === "on";

  const { supabase } = await getAuth();
  const { error } = id
    ? await supabase.from("toolkit_items").update({ ...values, published: publish }).eq("id", id)
    : await supabase.from("toolkit_items").insert({ ...values, published: publish });
  redirect(withNotice(PAGE, error ? { error: errorFor(error) } : { ok: id ? "itemSaved" : "itemAdded" }));
}

// Retire (hide) or restore an item.
export async function setToolkitPublished(form: FormData) {
  if (!(await can("content.manage"))) redirect(withNotice(PAGE, { error: "notAllowed" }));
  const id = String(form.get("id") ?? "");
  const publish = form.get("publish") === "true";
  if (!isUuid(id)) redirect(withNotice(PAGE, { error: "invalid" }));
  const { supabase } = await getAuth();
  const { error } = await supabase.from("toolkit_items").update({ published: publish }).eq("id", id);
  redirect(withNotice(PAGE, error ? { error: errorFor(error) } : { ok: publish ? "itemRestored" : "itemRetired" }));
}
