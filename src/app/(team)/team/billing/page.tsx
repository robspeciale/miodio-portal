// Team billing (/team/billing): invoices across clients, payments with
// refunds, on-site Strategy Session requests, and starting a care plan.
//
// Rights (checked again by every server action, src/lib/billing/team-actions.ts):
//   invoices.manage  create, send, void, record an offline payment (admins, superadmins)
//   refunds.issue    refund a payment; never automatic (admins, superadmins)
//   crm.manage       approve an on-site request (managers on their leads, admins)
//   billing.manage_plan  start a care plan (admins, superadmins)
// Row-level security decides which invoices and payments show: managers
// see only their assigned clients. "?status=open" filters the list.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isBillingConfigured } from "@/lib/billing/config";
import { listOffers, listOnsiteRequests, listPayments, listTeamInvoices, orgNames } from "@/lib/billing/queries";
import {
  approveOnsiteAction, createInvoiceAction, recordOfflineAction, refundAction, sendInvoiceAction, startCarePlanAction, voidInvoiceAction,
} from "@/lib/billing/team-actions";
import type { InvoiceStatus as Status } from "@/lib/billing/store";
import { InvoiceStatus, Money, NotSetUp, PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { ActionForm } from "@/components/billing/action-form";

const FILTERS: (Status | null)[] = [null, "draft", "open", "paid", "void"];
const NEW_LINES = 3; // empty lines on the "new invoice" form

export default async function TeamBillingPage({ searchParams }: PageProps<"/team/billing">) {
  await guardPage("/team/billing");
  const tb = await getTranslations("billing");
  const t = await getTranslations("billing.team");
  const format = await getFormatter();
  const settingsAccess = await can("billing.settings");
  const header = (
    <PageHeader eyebrow={t("eyebrow")} title={t("title")}
      actions={settingsAccess ? <Link href="/team/billing/settings" className="text-sm font-medium text-blue hover:underline">{t("settingsLink")}</Link> : undefined} />
  );
  if (!isBillingConfigured()) return <>{header}<NotSetUp /></>;

  const raw = (await searchParams).status;
  const status = FILTERS.includes(raw as Status) ? (raw as Status) : null;
  const [invoices, payments, names, offers, onsite, manage, refunds, startPlan, crm] = await Promise.all([
    listTeamInvoices(status), listPayments(), orgNames(), listOffers(), listOnsiteRequests(),
    can("invoices.manage"), can("refunds.issue"), can("billing.manage_plan"), can("crm.manage"),
  ]);
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const orgName = (id: string | null) => (id ? names.get(id) ?? "—" : "—");
  const listedOffers = offers.filter((o) => o.active);
  const carePlans = offers.filter((o) => o.active && o.offer_type === "care_plan");
  const clients = [...names.entries()];

  return (
    <>
      {header}
      <nav aria-label={t("filterLabel")} className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link key={f ?? "all"} href={f ? `/team/billing?status=${f}` : "/team/billing"} aria-current={f === status ? "page" : undefined}
            className={`rounded-full border px-3 py-1 text-sm ${f === status ? "border-blue text-blue" : "border-hair text-ink-2 hover:text-ink"}`}>
            {f ? tb(`status.${f}`) : t("all")}
          </Link>
        ))}
      </nav>

      <div className="flex flex-col gap-6">
        <Panel title={tb("invoices.title")}>
          {invoices.length === 0 ? <p className="text-ink-2">{tb("invoices.empty")}</p> : (
            <ul className="divide-y divide-hair">
              {invoices.map((inv) => (
                <li key={inv.id} className="flex flex-col gap-3 py-4 lg:flex-row lg:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{orgName(inv.org_id)} · {tb(`kind.${inv.kind}`)}{inv.number ? ` · ${inv.number}` : ""}</p>
                    <p className="text-xs text-ink-3">{date(inv.created_at)}{inv.due_date ? ` · ${tb("invoice.dueOn", { date: date(inv.due_date) })}` : ""}</p>
                  </div>
                  <Money cents={inv.total_cents} />
                  <InvoiceStatus status={inv.status} processing={inv.payment_processing} />
                  {manage && (inv.status === "draft" || inv.status === "open") && (
                    <div className="flex flex-wrap items-start gap-2">
                      {inv.status === "draft" && (
                        <ActionForm action={sendInvoiceAction} submitLabel={t("send")} variant="primary">
                          <input type="hidden" name="invoice" value={inv.id} />
                        </ActionForm>
                      )}
                      <ActionForm action={voidInvoiceAction} submitLabel={t("void")} variant="danger" confirmText={t("voidConfirm")}>
                        <input type="hidden" name="invoice" value={inv.id} />
                      </ActionForm>
                      {inv.status === "open" && !inv.payment_processing && (
                        <details className="w-full lg:w-auto">
                          <summary className="cursor-pointer text-sm text-blue">{t("offline")}</summary>
                          <ActionForm action={recordOfflineAction} submitLabel={t("record")} className="mt-2">
                            <input type="hidden" name="invoice" value={inv.id} />
                            <label className="flex flex-col gap-1 text-sm">
                              {t("offlineNote")}
                              <input name="note" required maxLength={500} className={inputClass} />
                            </label>
                          </ActionForm>
                        </details>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {manage && (
          <Panel title={t("new.title")}>
            <ActionForm action={createInvoiceAction} submitLabel={t("new.create")} successText={t("new.created")} variant="primary">
              <label className="flex flex-col gap-1 text-sm">
                {t("new.client")}
                <select name="org" required defaultValue="" className={inputClass}>
                  <option value="" disabled>{t("new.chooseClient")}</option>
                  {clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              {Array.from({ length: NEW_LINES }, (_, i) => (
                <fieldset key={i} className="grid gap-2 rounded-2xl border border-hair p-3 sm:grid-cols-[1fr_2fr_1fr]">
                  <legend className="px-1 text-xs text-ink-3">{t("new.line", { n: i + 1 })}</legend>
                  <select name="line_offer" defaultValue="" aria-label={t("new.offer")} className={inputClass}>
                    <option value="">{t("new.noOffer")}</option>
                    {listedOffers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                  <input name="line_description" aria-label={t("new.lineDescription")} placeholder={t("new.lineDescription")} maxLength={500} className={inputClass} />
                  <input name="line_amount" inputMode="decimal" aria-label={t("new.amount")} placeholder={t("new.amount")} className={inputClass} />
                </fieldset>
              ))}
              <label className="flex flex-col gap-1 text-sm">
                {t("new.description")}
                <textarea name="description" maxLength={500} rows={2} className={`${inputClass} py-2`} />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="apply_credit" defaultChecked />
                {t("new.applyCredit")}
              </label>
            </ActionForm>
          </Panel>
        )}

        <Panel title={t("payments.title")}>
          {payments.length === 0 ? <p className="text-ink-2">{t("payments.empty")}</p> : (
            <ul className="divide-y divide-hair">
              {payments.map((p) => (
                <li key={p.id} className="flex flex-col gap-2 py-3 lg:flex-row lg:items-center">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium">{orgName(p.org_id)} · {tb(`paymentKind.${p.kind}`)}</p>
                    <p className="text-xs text-ink-3">
                      {date(p.created_at)} · {tb(`method.${p.method}` as "method.card")} · {tb(`paymentStatus.${p.status}` as "paymentStatus.succeeded")}
                      {p.failure_reason ? ` · ${p.failure_reason}` : ""}
                    </p>
                  </div>
                  <Money cents={p.amount_cents} />
                  {refunds && p.kind === "payment" && p.status === "succeeded" && (
                    <details>
                      <summary className="cursor-pointer text-sm text-blue">{t("payments.refund")}</summary>
                      <ActionForm action={refundAction} submitLabel={t("payments.refundConfirm")} variant="danger" className="mt-2"
                        confirmText={t("payments.refundAreYouSure")}>
                        <input type="hidden" name="payment" value={p.id} />
                        <p className="text-xs text-ink-3">{t("payments.refundNote")}</p>
                        <label className="flex flex-col gap-1 text-sm">
                          {t("payments.refundAmount")}
                          <input name="amount" inputMode="decimal" className={inputClass} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          {t("payments.refundReason")}
                          <input name="reason" required maxLength={200} className={inputClass} />
                        </label>
                      </ActionForm>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {crm && (
          <Panel title={t("onsite.title")}>
            {onsite.length === 0 ? <p className="text-ink-2">{t("onsite.empty")}</p> : (
              <ul className="divide-y divide-hair">
                {onsite.map((b) => (
                  <li key={b.id} className="flex flex-col gap-2 py-3">
                    <p className="text-sm font-medium">{b.attendee_name} · {date(b.starts_at)}</p>
                    <ActionForm action={approveOnsiteAction} submitLabel={t("onsite.approve")} successText={t("onsite.sent")} variant="primary">
                      <input type="hidden" name="booking" value={b.id} />
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="travel" />
                        {t("onsite.travel")}
                      </label>
                    </ActionForm>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}

        {startPlan && (
          <Panel title={t("carePlan.title")}>
            {carePlans.length === 0 ? <p className="text-ink-2">{t("carePlan.noOffer")}</p> : (
              <ActionForm action={startCarePlanAction} submitLabel={t("carePlan.start")} variant="primary">
                <label className="flex flex-col gap-1 text-sm">
                  {t("new.client")}
                  <select name="org" required defaultValue="" className={inputClass}>
                    <option value="" disabled>{t("new.chooseClient")}</option>
                    {clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t("carePlan.offer")}
                  <select name="offer" className={inputClass}>
                    {carePlans.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t("carePlan.trialDays")}
                  <input name="trial_days" type="number" min={0} max={90} defaultValue={30} className={inputClass} />
                </label>
                {/* Bank (listed price) or card (with the card fee). Only used
                    while the client has no saved way to pay. */}
                <label className="flex flex-col gap-1 text-sm">
                  {t("carePlan.payMethod")}
                  <select name="pay_method" defaultValue="ach" className={inputClass}>
                    <option value="ach">{t("carePlan.payBank")}</option>
                    <option value="card">{t("carePlan.payCard")}</option>
                  </select>
                  <span className="text-xs text-ink-3">{t("carePlan.payNote")}</span>
                </label>
              </ActionForm>
            )}
          </Panel>
        )}
      </div>
    </>
  );
}
