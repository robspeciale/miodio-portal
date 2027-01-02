"use client";
// The pay card on the proposal link page, shown once the proposal is signed.
//   * Payments so far (paid, clearing, or failed).
//   * What can be paid now, each by bank (ACH) or card, at the same price: the
//     deposit and, when allowed, everything at once; after the deposit, the
//     balance. Picking one and pressing "Continue to payment" opens
//     Stripe's secure payment page; Stripe sends the client back here.
//   * Nothing left to pay: a thank-you.
// Prices come from the server (the database works them out); this only
// shows them.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { payProposal, type PayState } from "@/lib/agreements/proposal-actions";
import type { PayView } from "@/lib/agreements/proposal-server";
import { formatCents } from "@/lib/billing/money";
import { BANK_NO_FEE, BANK_NOTICE, bankOnceBox } from "@/lib/legal/words";
import { ErrorNote, Notice, primaryButton } from "@/components/auth/form-bits";

// preferred: the way to pay picked in an email; that choice starts selected.
export function PaySection({ link, number, view, depositPercent, preferred = "ach", bankNote = null }: {
  link: string; number: string; view: PayView; depositPercent: number; preferred?: "ach" | "card";
  // An online order: what to know about paying by bank. Null: a proposal the team made.
  bankNote?: string | null;
}) {
  const t = useTranslations("proposal.pay");
  const c = useTranslations("auth.common");
  const [state, act, pending] = useActionState(payProposal, {} as PayState);
  // A requested payment shows the team's name for it ("Second installment").
  const partName = (part: string, label?: string | null) => label || t(`${bankNote ? "orderPart" : "part"}.${part}`, { percent: depositPercent, rest: 100 - depositPercent });
  const [choice, setChoice] = useState(view.options[0] ? `${view.options[0].part}:${preferred}` : "");
  // Paying by bank needs their OK for exactly this amount. Another choice is
  // another box, so it starts unticked again.
  const [part, method] = choice.split(":");
  const option = method === "ach" ? view.options.find((o) => o.part === part) : undefined;
  const box = option && bankOnceBox(formatCents(option.ach), number);
  const [ticked, setTicked] = useState<{ text: string; at: string } | null>(null);
  const clearing = view.payments.some((p) => p.status === "processing");
  const paidUp = view.options.length === 0 && !clearing && view.payments.some((p) => p.status === "paid");

  return (
    <div className="flex flex-col gap-4" data-testid="pay-section">
      {view.payments.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-ink-2" data-testid="pay-history">
          {view.payments.map((p, i) => (
            <li key={i}>
              {t(`status.${p.status}`, { part: partName(p.part, p.label), method: t(`method.${p.method}`), amount: formatCents(Number(p.amount)) })}
            </li>
          ))}
        </ul>
      )}
      {clearing && <Notice>{t(bankNote ? "orderClearing" : "clearing")}</Notice>}
      {/* After a payment, while some is still unpaid: what is left in all. */}
      {!clearing && view.remaining > 0 && view.payments.some((p) => p.status === "paid") && (
        <p className="text-sm font-medium" data-testid="pay-remaining">{t("remaining", { amount: formatCents(view.remaining) })}</p>
      )}
      {paidUp && <p className="font-medium" data-testid="paid-up">{t("paidUp")}</p>}

      {view.options.length > 0 && !view.configured && <p className="text-ink-2" data-testid="pay-not-set-up">{t("notSetUp")}</p>}
      {view.options.length > 0 && view.configured && (
        <form action={act} className="flex flex-col gap-3">
          <input type="hidden" name="link" value={link} />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t("choose")}</legend>
            {view.options.flatMap((o) => (["ach", "card"] as const).map((m) => (
              <label key={`${o.part}:${m}`} className="flex items-start gap-2 rounded-xl border border-line p-3 text-sm">
                <input type="radio" name="choice" value={`${o.part}:${m}`} checked={choice === `${o.part}:${m}`} onChange={() => setChoice(`${o.part}:${m}`)} className="mt-1" />
                <span>
                  <span className="font-medium">{partName(o.part, o.label)}, {t(`method.${m}`)}: {formatCents(m === "ach" ? o.ach : o.card)}</span>
                  <span className="block text-ink-3">{m === "ach" ? BANK_NOTICE : t("hint.card")}</span>
                </span>
              </label>
            )))}
          </fieldset>
          <p className="text-sm text-ink-2" data-testid="pay-bank-note">{BANK_NO_FEE}</p>
          {box && (
            <label className="flex gap-3 text-sm" data-testid="bank-box">
              <input type="checkbox" required checked={ticked?.text === box} className="mt-0.5 size-5 shrink-0 accent-blue"
                onChange={(e) => setTicked(e.target.checked ? { text: box, at: new Date().toISOString() } : null)} />
              <span>{box}</span>
            </label>
          )}
          {box && <input type="hidden" name="bank_box" value={ticked?.text === box ? JSON.stringify(ticked) : ""} />}
          {state.error && <ErrorNote>{t(`errors.${state.error}`)}</ErrorNote>}
          <button type="submit" disabled={pending} className={primaryButton}>{pending ? c("working") : t("continue")}</button>
          <p className="text-xs text-ink-3">{t("secure")}</p>
        </form>
      )}
    </div>
  );
}
