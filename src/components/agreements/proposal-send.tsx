// The team's sending controls under the proposal link (team quote page):
//   * issued, not signed yet: "Email the proposal" to the signer;
//   * signed with a balance open: "Send payment request", with the amount
//     filled in with the whole balance and changeable (lower for a part
//     payment, never higher: the database refuses more than the balance).
// Both buttons are plain forms posting to server actions
// (src/lib/agreements/team-actions.ts), so they work without JavaScript.
import { getTranslations } from "next-intl/server";
import { emailProposal, requestPayment } from "@/lib/agreements/team-actions";
import { formatCents } from "@/lib/agreements/merge";
import { Field, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { PaymentNameField } from "./payment-name-field";

// The balance as the database sees it (public.proposal_balance).
export type ProposalBalance = {
  remaining_cents: number; requestable: boolean; open_request_cents: number | null; open_request_at: string | null;
  // Why no request can be sent now (migration 20261221100000):
  // "deposit" = nothing paid yet (the client pays the deposit on the link first);
  // "clearing" = a bank (ACH) payment is still clearing. Null otherwise.
  waiting_on?: "deposit" | "clearing" | null;
};

export async function ProposalSend({ quoteId, status, signerEmail, balance }: {
  quoteId: string; status: string; signerEmail: string | null; balance: ProposalBalance | null;
}) {
  const t = await getTranslations("agreements.team.send");

  // Issued, not signed yet: email the link.
  if (status === "sent") {
    return (
      <form action={emailProposal} className="mt-4 border-t border-line pt-4">
        <input type="hidden" name="quote" value={quoteId} />
        <p className="mb-3 text-sm text-ink-2">{t("emailHint", { email: signerEmail ?? "" })}</p>
        <button type="submit" className={buttonPrimary}>{t("email")}</button>
      </form>
    );
  }

  // Signed: the balance, and a payment request when one can be sent now.
  if (status !== "accepted" || !balance) return null;
  const left = Number(balance.remaining_cents);
  if (left <= 0) return <p className="mt-4 border-t border-line pt-4 text-sm text-ink-2">{t("paidInFull")}</p>;
  // Dollars for the amount box, such as "50.00".
  const dollars = (left / 100).toFixed(2);
  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-sm text-ink-2">{t("balance", { amount: formatCents(left) })}</p>
      {balance.open_request_cents !== null && (
        <p className="mt-1 text-xs text-ink-3">{t("openRequest", { amount: formatCents(Number(balance.open_request_cents)) })}</p>
      )}
      {balance.requestable ? (
        <form action={requestPayment} className="mt-3 grid gap-3">
          <input type="hidden" name="quote" value={quoteId} />
          <Field label={t("amount")}>
            {/* The browser stops amounts above the balance too; the database checks again. */}
            <input name="amount" type="number" inputMode="decimal" min="0.01" max={dollars} step="0.01" defaultValue={dollars}
                   required className={input} aria-describedby={`amount-hint-${quoteId}`} />
          </Field>
          <p id={`amount-hint-${quoteId}`} className="-mt-2 text-xs text-ink-3">{t("amountHint", { amount: formatCents(left) })}</p>
          {/* The payment's name: typed, or picked from the pills. */}
          <PaymentNameField label={t("name")} hint={t("nameHint")} inputClass={input} defaultValue={t("names.final")}
            choices={[t("names.second"), t("names.third"), t("names.milestone"), t("names.installment"), t("names.final")]} />
          <Field label={t("note")}>
            <textarea name="note" rows={2} maxLength={500} className={input} placeholder={t("notePlaceholder")} />
          </Field>
          <div>
            <button type="submit" className={balance.open_request_cents !== null ? buttonSecondary : buttonPrimary}>
              {balance.open_request_cents !== null ? t("resend") : t("request")}
            </button>
          </div>
        </form>
      ) : (
        // Say why: waiting on the deposit, or on a bank payment that is clearing.
        <p className="mt-2 text-xs text-ink-3">{balance.waiting_on === "deposit" ? t("waitingDeposit") : t("notNow")}</p>
      )}
    </div>
  );
}
