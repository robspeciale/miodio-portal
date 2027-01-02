"use server";
// What the team does with orders: mark one as checked, sign a paid one for
// MioDio, cancel one and refund it in full, and change the texts and delivery
// times (Team settings > Online orders). All run with the person's own
// session, so the database decides who may and logs it.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { errorFor } from "@/lib/agreements/notices";
import { isUuid } from "@/lib/agreements/queries";
import { getStripe, isBillingConfigured } from "@/lib/billing/config";
import { billingDeps } from "@/lib/billing/deps";
import { issueRefund } from "@/lib/billing/refunds";
import { signSession } from "@/lib/session-orders/sign";
import { readOrderSettings } from "./settings";
import { closeCheckoutPage, finishSigned, refundOrder, sendCancelled, type Cancelled } from "./signing";

export async function markOrderChecked(form: FormData) {
  const id = form.get("order");
  if (!isUuid(id)) return;
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("order_reviewed", { p_order: id });
  if (error) console.error("order check failed", error.code);
  revalidatePath("/team/orders");
}

// "Sign for MioDio": the order is paid, so MioDio's adopted signature is added
// and both sides get the signed copy.
export async function signOrder(form: FormData) {
  const quote = form.get("quote");
  if (!isUuid(quote)) return;
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("order_sign", { p_quote: quote });
  if (error) console.error("order sign failed", error.code);
  else finishSigned(data as string);
  redirect(`/team/orders?${error ? `error=${errorFor(error)}` : "ok=orderSigned"}`);
}

// The same for a paid Strategy Session.
export async function signSessionOrder(form: FormData) {
  const id = form.get("order");
  if (!isUuid(id)) return;
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("session_order_sign", { p_order: id });
  if (error) console.error("session sign failed", error.code);
  // Signed. A copy that can't be sent now goes out with the next 5-minute job.
  else if (data) await signSession(billingDeps(), id, true);
  redirect(`/team/orders?${error ? `error=${errorFor(error)}` : data ? "ok=orderSigned" : "error=needsCountersign"}`);
}

// "Cancel and refund in full", for an order MioDio can't deliver as written.
// The box on the form must be ticked. If a payment page
// can't be closed or a refund fails, pressing it again
// finishes the rest.
export async function cancelOrder(form: FormData) {
  const quoteId = form.get("quote");
  if (!isUuid(quoteId)) return;
  if (form.get("sure") !== "yes") redirect("/team/orders?error=invalid");
  if (!isBillingConfigured()) redirect("/team/orders?error=notConfigured");
  const { supabase, claims } = await getAuth();
  const { data, error } = await supabase.rpc("order_cancel", { p_quote: quoteId });
  if (error) {
    console.error("order cancel failed", error.code);
    redirect(`/team/orders?error=${error.code === "55000" ? "orderClearing" : errorFor(error)}`);
  }
  const cancelled = data as Cancelled;
  const deps = billingDeps();
  const ok = await refundOrder(cancelled, {
    closeCheckout: (id) => closeCheckoutPage(getStripe().checkout.sessions, id),
    refund: (paymentId) => issueRefund(deps, { paymentId, amountCents: null, reason: "Order cancelled by MioDio", requestedBy: claims?.sub as string }),
  });
  if (!ok) redirect("/team/orders?error=orderRefundFailed");
  const { data: q } = await supabase.from("quotes").select("signer_email, signer_name, proposal_number, title").eq("id", quoteId).maybeSingle();
  if (q?.signer_email) {
    await sendCancelled({
      to: q.signer_email, name: q.signer_name, label: `MD-${q.proposal_number}`, title: q.title, quoteId, refunded: cancelled.payments.length > 0,
    }).catch((e) => console.error("order cancelled email failed", e instanceof Error ? e.name : "error"));
  }
  redirect("/team/orders?ok=orderCancelled");
}

export async function saveOrderSettings(form: FormData) {
  const oneLine = (v: string) => v.replace(/\s+/g, " ").trim();
  const text = (name: string) => String(form.get(name) ?? "");
  // Saved only when everything was understood: a typo must not silently become
  // the standard text or number.
  const asked = {
    confirmations: form.getAll("confirmation").map((v) => oneLine(String(v))), signNote: oneLine(text("signNote")),
    notIncluded: text("notIncluded").split("\n").map(oneLine).filter(Boolean).join("\n"),
    bankNote: oneLine(text("bankNote")), busyNote: oneLine(text("busyNote")), autoSign: form.get("autoSign") === "on",
    starterDays: Number(text("starterDays")), fullDays: Number(text("fullDays")), limitCents: Math.round(Number(text("limit")) * 100),
  };
  const value = readOrderSettings(asked);
  const same = (Object.keys(value) as (keyof typeof value)[]).every((k) => JSON.stringify(value[k]) === JSON.stringify(asked[k]));
  let notice = "error=invalid";
  if (same) {
    const { supabase } = await getAuth();
    const { data, error } = await supabase.from("settings").update({ value }).eq("key", "orders").select("key");
    if (error) console.error("order settings save failed", error.code);
    notice = error ? "error=generic" : data.length ? "ok=orderSettingsSaved" : "error=notAllowed";
  }
  redirect(`/team/settings?${notice}#orders`);
}
