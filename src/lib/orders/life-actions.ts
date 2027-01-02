"use server";
// The buttons of a running order.
//   The customer, on the order's own page: cancel it.
//   The team, on the order's proposal page: start work, send the ready
//   notice, hand over, and record a cancellation that came in writing.
// The database checks who may, and that each step comes in its turn.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sessionKeys, visitor } from "@/lib/agreements/proposal-server";
import { isUuid } from "@/lib/agreements/queries";
import { errorFor } from "@/lib/agreements/notices";
import { getAuth } from "@/lib/auth/session";
import { isBillingConfigured } from "@/lib/billing/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { afterCustomerCancel, lifeDeps, loadContact, readyEmail, type CancelAnswer, type OrderLife } from "./life";
import { sendEmail } from "../email/resend";

export type CancelState = { error?: "changed" | "clearing" | "failed" };

// What the screen said, so nothing happens if it changed since.
const seen = (form: FormData) => ({
  p_seen: form.get("seen") === "after" ? "after" : "before", p_refund: Number(form.get("refund")) || 0,
});

// Only a cancellation before work starts can mean a refund, so only that one
// needs Stripe. The database answers "changed" if the form names the wrong one.
const needsStripe = (form: FormData) => seen(form).p_seen === "before" && !isBillingConfigured();

export async function cancelMyOrder(_prev: CancelState, form: FormData): Promise<CancelState> {
  const link = String(form.get("link") ?? "");
  const keys = await sessionKeys(link);
  if (!keys || needsStripe(form)) return { error: "failed" };
  const db = createAdminClient();
  const who = await visitor();
  const { data, error } = await db.rpc("order_page_cancel", {
    p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash, ...seen(form), p_ip: who.ip, p_user_agent: who.ua,
  });
  if (error) {
    console.error("order cancel failed", error.code);
    return { error: error.code === "55000" ? "clearing" : "failed" };
  }
  const answer = data as CancelAnswer;
  if (answer.status === "cancelled") await afterCustomerCancel(lifeDeps(db), answer);
  revalidatePath(`/o/${link}`);
  return answer.status === "changed" ? { error: "changed" } : {};
}

const back = (quote: string, notice: string) => redirect(`/team/quotes/${quote}?${notice}`);

export async function startWork(form: FormData) {
  const quote = form.get("quote");
  if (!isUuid(quote)) return;
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("order_start_work", { p_quote: quote });
  back(quote, error ? `error=${errorFor(error)}` : "ok=workStarted");
}

export async function sendReady(form: FormData) {
  const quote = form.get("quote");
  if (!isUuid(quote)) return;
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("order_work_ready", { p_quote: quote, p_preview: String(form.get("preview") ?? "").trim() });
  if (error) return back(quote, `error=${errorFor(error)}`);
  let notice = "ok=readySent";
  try {
    const { data } = await supabase.rpc("order_team_state", { p_quote: quote });
    const contact = await loadContact(createAdminClient(), quote);
    if (contact) await sendEmail(readyEmail(contact, quote, data as OrderLife));
  } catch (e) {
    console.error("ready email failed", e instanceof Error ? e.name : "error");
    notice = "error=readyEmailFailed";
  }
  back(quote, notice);
}

export async function handOver(form: FormData) {
  const quote = form.get("quote");
  if (!isUuid(quote)) return;
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("order_hand_over", { p_quote: quote });
  back(quote, error ? `error=${errorFor(error)}` : "ok=handedOver");
}

export async function cancelInWriting(form: FormData) {
  const quote = form.get("quote");
  if (!isUuid(quote)) return;
  if (form.get("sure") !== "yes") back(quote, "error=invalid");
  if (needsStripe(form)) back(quote, "error=notConfigured");
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("order_cancel_in_writing", { p_quote: quote, ...seen(form) });
  if (error) return back(quote, `error=${error.code === "55000" ? "orderClearing" : errorFor(error)}`);
  const answer = data as CancelAnswer;
  if (answer.status === "changed") back(quote, "error=orderChanged");
  else await afterCustomerCancel(lifeDeps(createAdminClient()), answer);
  back(quote, "ok=customerCancelled");
}
