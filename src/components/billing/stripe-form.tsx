"use client";
// Stripe's Payment Element inside the portal, for two jobs:
//   * "pay":   pay one open invoice (card or bank transfer). The server
//              action startInvoicePayment returns the invoice payment's
//              client secret and whether bank transfer goes first ($1,000+).
//   * "setup": save a new card or bank account for later (care plans).
// Card and bank details are typed into Stripe's own fields (frames from
// js.stripe.com); they never touch MioDio's servers. For a bank account,
// Stripe shows its own ACH authorization (mandate) text before confirming.
//
// Nothing loads until the person presses the button, so Stripe.js is only
// fetched on a billing page, when it is really needed.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { BANK_NOTICE } from "@/lib/legal/words";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";

type Start = () => Promise<{ ok: true; clientSecret: string; bankFirst?: boolean } | { ok: false; error: string }>;

type Props = {
  mode: "pay" | "setup";
  publishableKey: string;
  start: Start;
  openLabel: string;
  // Where Stripe sends the person back after a bank login or 3-D Secure.
  returnPath: string;
  // Paying by bank needs this box ticked (the legal answer A14), and saved
  // before Stripe is asked. Null: no box (a bank account saved for later).
  bank?: { box: string; save: (tick: { text: string; at: string }) => Promise<{ ok: true } | { ok: false; error: string }> } | null;
};

// One Stripe.js per page, loaded on first use.
let stripePromise: Promise<Stripe | null> | null = null;
const getStripe = (key: string) => (stripePromise ??= loadStripe(key));

export function StripeForm({ mode, publishableKey, start, openLabel, returnPath, bank = null }: Props) {
  const t = useTranslations("billing");
  const [secret, setSecret] = useState<{ clientSecret: string; bankFirst: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!secret) {
    return (
      <div className="flex flex-col gap-2">
        <button type="button" disabled={loading}
          className="inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          onClick={async () => {
            setLoading(true);
            setError(null);
            const result = await start();
            setLoading(false);
            if (result.ok) setSecret({ clientSecret: result.clientSecret, bankFirst: result.bankFirst ?? false });
            else setError(result.error);
          }}>
          {loading ? t("pay.loading") : openLabel}
        </button>
        {error && <p role="alert" className="text-sm text-amber">{t(`errors.${error}` as "errors.generic")}</p>}
      </div>
    );
  }

  return (
    <Elements stripe={getStripe(publishableKey)} options={{ clientSecret: secret.clientSecret, appearance: { theme: "night" } }}>
      <Inner mode={mode} bankFirst={secret.bankFirst} returnPath={returnPath} bank={bank} onCancel={() => setSecret(null)} />
    </Elements>
  );
}

function Inner({ mode, bankFirst, returnPath, bank, onCancel }: Pick<Props, "mode" | "returnPath" | "bank"> & { bankFirst: boolean; onCancel: () => void }) {
  const t = useTranslations("billing");
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [type, setType] = useState<string | null>(null); // what is open in Stripe's form
  const [ticked, setTicked] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setBusy(true);
    setMessage(null);
    if (bank && type === "us_bank_account") {
      const saved = await bank.save({ text: bank.box, at: ticked ?? "" }).catch(() => ({ ok: false as const, error: "generic" }));
      if (!saved.ok) { setBusy(false); setMessage({ ok: false, text: t(`errors.${saved.error}` as "errors.generic") }); return; }
    }
    const confirmParams = { return_url: `${window.location.origin}${returnPath}` };
    // "if_required": stay on the page unless the bank needs its own window.
    const result = mode === "pay"
      ? await stripe.confirmPayment({ elements, confirmParams, redirect: "if_required" })
      : await stripe.confirmSetup({ elements, confirmParams, redirect: "if_required" });
    setBusy(false);
    // Stripe's own message is shown as is: it explains a declined card in
    // the person's language and never contains the card number.
    if (result.error) setMessage({ ok: false, text: result.error.message ?? t("pay.failed") });
    else {
      setMessage({ ok: true, text: mode === "pay" ? t("pay.success") : t("methods.saved") });
      // The webhook updates the page's data in a moment; reload to show it.
      setTimeout(() => window.location.reload(), 2500);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {mode === "pay" && bankFirst && <p className="text-sm text-ink-2">{t("pay.bankFirstNote")}</p>}
      <PaymentElement onChange={(e) => setType(e.value.type)} options={{ paymentMethodOrder: bankFirst ? ["us_bank_account", "card"] : ["card", "us_bank_account"] }} />
      {type === "us_bank_account" && mode === "pay" && <p className="text-sm text-ink-2">{BANK_NOTICE}</p>}
      {bank && type === "us_bank_account" && (
        <label className="flex gap-3 text-sm">
          <input type="checkbox" required checked={ticked !== null} onChange={(e) => setTicked(e.target.checked ? new Date().toISOString() : null)} className="mt-0.5 size-5 shrink-0 accent-blue" />
          <span>{bank.box}</span>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={!stripe || busy || message?.ok === true}
          className="inline-flex min-h-11 cursor-pointer items-center rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
          {busy ? t("pay.submitting") : mode === "pay" ? t("pay.submit") : t("methods.save")}
        </button>
        <button type="button" onClick={onCancel} disabled={busy}
          className="inline-flex min-h-11 cursor-pointer items-center rounded-xl border border-hair px-4 text-sm hover:border-ink-3">
          {t("methods.cancel")}
        </button>
      </div>
      {message && <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-ice" : "text-amber"}`}>{message.text}</p>}
    </form>
  );
}
