"use server";
// What the team does with orders: mark one as checked, and change the texts
// and delivery times (Team settings > Online orders). Both run with the
// person's own session, so the database decides who may and logs it.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/agreements/queries";
import { readOrderSettings } from "./settings";

export async function markOrderChecked(form: FormData) {
  const id = form.get("order");
  if (!isUuid(id)) return;
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("order_reviewed", { p_order: id });
  if (error) console.error("order check failed", error.code);
  revalidatePath("/team/orders");
}

export async function saveOrderSettings(form: FormData) {
  const text = (name: string) => String(form.get(name) ?? "");
  // Saved only when everything was understood: a typo must not silently become
  // the standard text or number.
  const asked = {
    waiver: text("waiver").replace(/\s+/g, " ").trim(), bankNote: text("bankNote").replace(/\s+/g, " ").trim(),
    busyNote: text("busyNote").replace(/\s+/g, " ").trim(),
    starterDays: Number(text("starterDays")), fullDays: Number(text("fullDays")), limitCents: Math.round(Number(text("limit")) * 100),
  };
  const value = readOrderSettings(asked);
  const same = (Object.keys(value) as (keyof typeof value)[]).every((k) => value[k] === asked[k]);
  let notice = "error=invalid";
  if (same) {
    const { supabase } = await getAuth();
    const { data, error } = await supabase.from("settings").update({ value }).eq("key", "orders").select("key");
    if (error) console.error("order settings save failed", error.code);
    notice = error ? "error=generic" : data.length ? "ok=orderSettingsSaved" : "error=notAllowed";
  }
  redirect(`/team/settings?${notice}#orders`);
}
