// One invoice (/billing/invoices/<id>): its lines, the credit taken off,
// the sales tax line (only when tax is above zero), the total, what is due,
// the payments so far, and paying it inside the portal with Stripe's
// Payment Element (card or bank transfer; bank transfer first from $1,000).
//
// Only the Owner can pay (billing.pay; a lead company's Owner through
// offers.buy). An invoice of another company is "not found": the database
// hides it.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { isBillingConfigured, publishableKey } from "@/lib/billing/config";
import { clientRights, getInvoice, invoiceBankBox } from "@/lib/billing/queries";
import { saveInvoiceConsent, startInvoicePayment } from "@/lib/billing/actions";
import { InvoiceStatus, Money, NotSetUp, PageHeader, Panel } from "@/components/billing/parts";
import { StripeForm } from "@/components/billing/stripe-form";

export default async function InvoicePage({ params }: PageProps<"/billing/invoices/[id]">) {
  const { id } = await params;
  await guardPage(`/billing/invoices/${id}`);
  const tb = await getTranslations("billing");
  const format = await getFormatter();
  if (!isBillingConfigured()) return <><PageHeader eyebrow={tb("invoice.eyebrow")} title={tb("client.title")} /><NotSetUp /></>;
  const invoice = await getInvoice(id);
  if (!invoice || !invoice.org_id || invoice.status === "draft") notFound();
  const rights = await clientRights(invoice.org_id);
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const key = publishableKey();
  const payable = invoice.status === "open" && invoice.amount_due_cents > 0 && !invoice.payment_processing;
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });

  return (
    <>
      <Link href="/billing" className="text-sm text-ink-2 hover:text-ink">← {tb("invoice.back")}</Link>
      <div className="mt-4">
        <PageHeader eyebrow={tb(`kind.${invoice.kind}`)} title={invoice.number ? tb("invoice.title", { number: invoice.number }) : tb("invoice.eyebrow")}
          actions={<InvoiceStatus status={invoice.status} processing={invoice.payment_processing} />} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel>
          {invoice.description && <p className="mb-4 whitespace-pre-line text-ink-2">{invoice.description}</p>}
          <div className="overflow-x-auto">
            {/* Scrolls sideways on its own if a phone is too narrow for every column. */}
          <table className="w-full text-sm">
            <caption className="sr-only">{tb("invoice.eyebrow")}</caption>
            <thead>
              <tr className="border-b border-hair text-left text-xs text-ink-3">
                <th scope="col" className="py-2 font-medium">{tb("invoice.line")}</th>
                <th scope="col" className="py-2 text-right font-medium">{tb("invoice.qty")}</th>
                <th scope="col" className="py-2 text-right font-medium">{tb("invoice.amount")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hair">
              {invoice.items.map((item) => (
                <tr key={item.id}>
                  <td className="py-2 pr-3">{item.description}</td>
                  <td className="py-2 text-right font-mono">{item.quantity}</td>
                  <td className="py-2 text-right"><Money cents={item.amount_cents} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot className="text-right">
              <tr className="border-t border-hair"><th scope="row" colSpan={2} className="pt-3 font-normal text-ink-2">{tb("invoice.subtotal")}</th><td className="pt-3"><Money cents={invoice.subtotal_cents} /></td></tr>
              {invoice.credit_applied_cents > 0 && (
                <tr><th scope="row" colSpan={2} className="font-normal text-ink-2">{tb("invoice.credit")}</th><td>−<Money cents={invoice.credit_applied_cents} /></td></tr>
              )}
              {/* Sales tax shows only when there is some (off at launch). */}
              {invoice.tax_cents > 0 && (
                <tr><th scope="row" colSpan={2} className="font-normal text-ink-2">{tb("invoice.tax")}</th><td><Money cents={invoice.tax_cents} /></td></tr>
              )}
              <tr><th scope="row" colSpan={2} className="pt-2 font-medium">{tb("invoice.total")}</th><td className="pt-2 font-medium"><Money cents={invoice.total_cents} /></td></tr>
              {invoice.amount_paid_cents > 0 && (
                <tr><th scope="row" colSpan={2} className="font-normal text-ink-2">{tb("invoice.paid")}</th><td><Money cents={invoice.amount_paid_cents} /></td></tr>
              )}
              {invoice.status === "open" && (
                <tr><th scope="row" colSpan={2} className="font-medium">{tb("invoice.amountDue")}</th><td className="font-medium"><Money cents={invoice.amount_due_cents} /></td></tr>
              )}
            </tfoot>
          </table></div>
          <p className="mt-4 text-xs text-ink-3">
            {invoice.status === "paid" && invoice.paid_at ? tb("invoice.paidOn", { date: date(invoice.paid_at) })
              : invoice.due_date ? tb("invoice.dueOn", { date: date(invoice.due_date) }) : null}
          </p>
          {invoice.invoice_pdf_url && (
            <a href={invoice.invoice_pdf_url} rel="noopener noreferrer" target="_blank" className="mt-3 inline-block text-sm font-medium text-blue hover:underline">
              {tb("invoice.pdf")}
            </a>
          )}
        </Panel>

        <div className="flex flex-col gap-6">
          {invoice.payment_processing && <Panel><p className="text-sm text-ink-2">{tb("invoice.processing")}</p></Panel>}
          {payable && (
            <Panel title={tb("pay.title")}>
              {!rights.canPay ? <p className="text-sm text-ink-2">{tb("pay.ownerOnly")}</p> : key && (
                <StripeForm mode="pay" publishableKey={key} start={startInvoicePayment.bind(null, invoice.id)}
                  openLabel={tb("pay.button", { amount: usd(invoice.amount_due_cents) })} returnPath={`/billing/invoices/${invoice.id}`}
                  bank={{ box: invoiceBankBox(invoice), save: saveInvoiceConsent.bind(null, invoice.id) }} />
              )}
            </Panel>
          )}
          <Panel title={tb("invoice.payments")}>
            {invoice.payments.length === 0 ? <p className="text-sm text-ink-2">{tb("invoice.noPayments")}</p> : (
              <ul className="flex flex-col gap-3 text-sm">
                {invoice.payments.map((p) => (
                  <li key={p.id}>
                    <span className="block font-medium">
                      {tb(`paymentKind.${p.kind}`)} · <Money cents={p.amount_cents} />
                    </span>
                    <span className="block text-xs text-ink-3">
                      {date(p.created_at)} · {tb(`method.${p.method}` as "method.card")} · {tb(`paymentStatus.${p.status}` as "paymentStatus.succeeded")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
