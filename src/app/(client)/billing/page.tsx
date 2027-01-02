// Billing (/billing): the client's invoices, care plan, saved payment
// methods, open credits and billing address (Build spec, flows 2, 5 and 6).
//
// Who sees what (the database decides, the page only hides buttons):
//   billing.view          invoices, plan and credits (Owner, Member; a lead
//                         company through offers.buy)
//   billing.pay           pay an open invoice (the Owner)
//   billing.manage_methods  add or remove cards and bank accounts (Owner)
//   billing.manage_plan   change or cancel the care plan (Owner)
// When Stripe's keys are missing, a calm "Billing is not set up yet"
// panel shows instead of anything that could fail.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getCurrentOrg } from "@/lib/client/queries";
import { isBillingConfigured, publishableKey } from "@/lib/billing/config";
import {
  clientRights, getBillingAddress, listCredits, listInvoices, listMethods, listOffers, listSubscriptions, isRunning, offeredPlan, planBankBox, planEndsOn,
} from "@/lib/billing/queries";
import { cancelPlanAction, removeMethodAction, saveAddressAction, savePlanConsent, startAddMethod, choosePlanMethodAction } from "@/lib/billing/actions";
import { currentPriceCents } from "@/lib/billing/offers";
import { InvoiceStatus, Money, NotSetUp, PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { ActionForm } from "@/components/billing/action-form";
import { CancelPlan } from "@/components/billing/cancel-plan";
import { dayInNewYork, longDate } from "@/lib/agreements/proposal-docs";
import { planEndsWords } from "@/lib/legal/words";
import { StripeForm } from "@/components/billing/stripe-form";

export default async function BillingPage() {
  await guardPage("/billing");
  const t = await getTranslations("billing.client");
  const tb = await getTranslations("billing");
  const format = await getFormatter();
  const org = await getCurrentOrg();
  const header = <PageHeader eyebrow={t("eyebrow")} title={t("title")} />;

  if (!isBillingConfigured()) return <>{header}<NotSetUp /></>;
  if (!org) return <>{header}<Panel><p className="text-ink-2">{t("noOrg")}</p></Panel></>;
  const rights = await clientRights(org.id);
  if (!rights.canView) return <>{header}<Panel><p className="text-ink-2">{t("noAccess")}</p></Panel></>;

  const [invoices, plans, credits, address, offers, methods] = await Promise.all([
    listInvoices(org.id), listSubscriptions(org.id), listCredits(org.id), getBillingAddress(org.id), listOffers(),
    rights.canManageMethods ? listMethods(org.id) : Promise.resolve([]),
  ]);
  // A plan the team set up, waiting for their OK.
  const offered = await offeredPlan(org.id);
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const failing = plans.find((p) => p.payment_failed_at && p.status !== "canceled");
  const carePlans = offers.filter((o) => o.offer_type === "care_plan" && o.active);
  const key = publishableKey();
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const runningPlans = plans.filter(isRunning);
  // Paying the plan from a bank account needs their OK for the monthly debit.
  const planBox = runningPlans[0] ? planBankBox(runningPlans[0]) : null;

  return (
    <>
      {header}

      {/* The failed-payment banner (flow 6, step 3). */}
      {failing && (
        <div role="alert" className="mb-6 rounded-2xl border border-amber/40 bg-amber/10 p-4 sm:p-5">
          <p className="font-medium text-amber">{tb("banner.title")}</p>
          <p className="mt-1 text-sm text-ink-2">{failing.retries_exhausted_at ? tb("banner.pastDue") : tb("banner.body")}</p>
          {rights.canManageMethods && <a href="#methods" className="mt-2 inline-block text-sm font-medium text-blue hover:underline">{tb("banner.action")}</a>}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-6">
          <Panel title={tb("invoices.title")}>
            {invoices.length === 0 ? <p className="text-ink-2">{tb("invoices.empty")}</p> : (
              <ul className="divide-y divide-hair">
                {invoices.map((inv) => (
                  <li key={inv.id}>
                    <Link href={`/billing/invoices/${inv.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 hover:text-ink">
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{tb(`kind.${inv.kind}`)}{inv.number ? ` · ${inv.number}` : ""}</span>
                        <span className="block text-xs text-ink-3">{date(inv.created_at)}{inv.due_date && inv.status === "open" ? ` · ${tb("invoice.dueOn", { date: date(inv.due_date) })}` : ""}</span>
                      </span>
                      <Money cents={inv.total_cents} />
                      <InvoiceStatus status={inv.status} processing={inv.payment_processing} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <div id="care-plan" className="scroll-mt-20"><Panel title={tb("plan.title")}>
            {offered && rights.canManagePlan && (
              <p className="mb-4">{tb("plan.offered")} <Link href={`/billing/plans/${offered}`} className="font-medium text-blue hover:underline">{tb("plan.offeredLink")}</Link></p>
            )}
            {plans.length === 0 ? <p className="text-ink-2">{tb("plan.none")}</p> : plans.map((p) => (
              <div key={p.id} className="flex flex-col gap-3">
                <p className="font-medium">
                  {offers.find((o) => o.id === p.offer_id)?.name ?? tb("plan.title")} · {tb(`planStatus.${p.status}` as "planStatus.active")}
                </p>
                <p className="text-sm text-ink-2">
                  {p.cancel_at_period_end && p.current_period_end ? tb("plan.endsAt", { date: date(p.current_period_end) })
                    : p.status === "trialing" && p.trial_end ? tb("plan.trialEnds", { date: date(p.trial_end) })
                    : p.current_period_end ? tb("plan.renews", { date: date(p.current_period_end) }) : null}
                </p>
                <PlanPrice plan={p} offer={offers.find((o) => o.id === p.offer_id)} usd={usd} tb={tb} />
                {rights.canManagePlan && p.status !== "canceled" && (
                  <div className="flex flex-col gap-4 border-t border-hair pt-4">
                    {/* Another plan has its own page: what it costs, from when, and what they agree to. */}
                    {!p.cancel_at_period_end && ["active", "trialing"].includes(p.status) && carePlans.some((o) => o.id !== p.offer_id) && (
                      <div className="text-sm">
                        <p className="mb-2">{tb("plan.change")}</p>
                        <ul className="flex flex-col gap-2">
                          {carePlans.filter((o) => o.id !== p.offer_id && o.key).map((o) => (
                            <li key={o.id}><Link href={`/billing/plans/${o.key}`} className="font-medium text-blue hover:underline">{o.name}</Link></li>
                          ))}
                        </ul>
                        <p className="mt-2 text-xs text-ink-3">{tb("plan.changeNote")}</p>
                      </div>
                    )}
                    {p.cancel_at_period_end ? (
                      <ActionForm action={cancelPlanAction} variant="outline" submitLabel={tb("plan.resume")}>
                        <input type="hidden" name="org" value={org.id} />
                        <input type="hidden" name="subscription" value={p.stripe_subscription_id} />
                        <input type="hidden" name="cancel" value="false" />
                      </ActionForm>
                    ) : <CancelPlan org={org.id} subscription={p.stripe_subscription_id} words={planEndsWords(longDate(dayInNewYork(planEndsOn(p))))} />}
                  </div>
                )}
              </div>
            ))}
          </Panel></div>
        </div>

        <div className="flex flex-col gap-6">
          {credits.length > 0 && (
            <Panel title={tb("credits.title")}>
              <ul className="flex flex-col gap-3">
                {credits.map((c) => (
                  <li key={c.id} className="text-sm">
                    <span className="block font-medium">{tb(`credits.${c.kind}` as "credits.goodwill")}</span>
                    <span className="block text-ink-2">
                      {tb("credits.left", { amount: format.number(c.remaining_cents / 100, { style: "currency", currency: "USD" }) })}
                      {c.ends_at ? ` · ${tb("credits.ends", { date: date(c.ends_at) })}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-ink-3">{tb("credits.note")}</p>
            </Panel>
          )}

          <div id="methods">
            <Panel title={tb("methods.title")}>
              {!rights.canManageMethods ? <p className="text-sm text-ink-2">{tb("methods.ownerOnly")}</p> : (
                <div className="flex flex-col gap-4">
                  {methods.length === 0 ? <p className="text-sm text-ink-2">{tb("methods.empty")}</p> : (
                    <ul className="flex flex-col gap-3">
                      {methods.map((m) => (
                        <li key={m.id} className="flex flex-wrap items-center gap-3 text-sm">
                          <span className="min-w-0 flex-1">
                            {m.type === "card"
                              ? tb("methods.card", { brand: m.brand ?? "", last4: m.last4 ?? "" })
                              : tb("methods.bank", { bank: m.brand ?? "", last4: m.last4 ?? "" })}
                            {m.exp_month && m.exp_year ? <span className="block text-xs text-ink-3">{tb("methods.expires", { month: m.exp_month, year: m.exp_year })}</span> : null}
                          </span>
                          {runningPlans.length > 0 && (
                            <ActionForm action={choosePlanMethodAction} submitLabel={tb("methods.usePlan")} variant="outline"
                              successText={tb("methods.usePlanSaved")}
                              confirmText={m.type === "card" ? tb("methods.usePlanCardConfirm") : undefined}>
                              <input type="hidden" name="org" value={org.id} />
                              <input type="hidden" name="method" value={m.stripe_payment_method_id} />
                              {m.type !== "card" && planBox && (
                                <label className="flex max-w-md gap-3">
                                  <input type="checkbox" name="bank_ok" required className="mt-0.5 size-5 shrink-0 accent-blue" />
                                  <input type="hidden" name="bank_words" value={planBox} />
                                  <span>{planBox}</span>
                                </label>
                              )}
                            </ActionForm>
                          )}
                          <ActionForm action={removeMethodAction} submitLabel={tb("methods.remove")} variant="danger" confirmText={tb("methods.removeConfirm")}>
                            <input type="hidden" name="org" value={org.id} />
                            <input type="hidden" name="method" value={m.stripe_payment_method_id} />
                          </ActionForm>
                        </li>
                      ))}
                    </ul>
                  )}
                  {key && (address ? (
                    <StripeForm mode="setup" publishableKey={key} start={startAddMethod.bind(null, org.id)}
                      openLabel={tb("methods.add")} returnPath="/billing"
                      bank={planBox ? { box: planBox, save: savePlanConsent.bind(null, org.id) } : null} />
                  ) : <p className="text-sm text-ink-2">{tb("address.missing")}</p>)}
                </div>
              )}
            </Panel>
          </div>

          <Panel title={tb("address.title")}>
            {address ? (
              <p className="mb-4 whitespace-pre-line text-sm text-ink-2">
                {[address.line1, address.line2, `${address.city}, ${address.state} ${address.postal_code}`].filter(Boolean).join("\n")}
              </p>
            ) : <p className="mb-4 text-sm text-ink-2">{tb("address.missing")}</p>}
            {rights.canEditAddress && (
              <ActionForm action={saveAddressAction} submitLabel={tb("address.save")} successText={tb("address.saved")}>
                <input type="hidden" name="org" value={org.id} />
                <AddressField name="line1" label={tb("address.line1")} value={address?.line1} required autoComplete="address-line1" />
                <AddressField name="line2" label={tb("address.line2")} value={address?.line2 ?? ""} autoComplete="address-line2" />
                <AddressField name="city" label={tb("address.city")} value={address?.city} required autoComplete="address-level2" />
                <div className="grid grid-cols-2 gap-3">
                  <AddressField name="state" label={tb("address.state")} value={address?.state} required autoComplete="address-level1" maxLength={2} />
                  <AddressField name="postal_code" label={tb("address.postal")} value={address?.postal_code} required autoComplete="postal-code" maxLength={10} />
                </div>
              </ActionForm>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

// What the care plan costs a month and how it is paid now, from Stripe: a
// plan keeps its price when the catalog changes. Bank and card cost the same.
function PlanPrice({ plan, offer, usd, tb }: {
  plan: { pay_method: "ach" | "card" | null; amount_cents: number | null; status: string };
  offer: { list_price_cents: number | null; founding_price_cents: number | null } | undefined;
  usd: (cents: number) => string;
  tb: (key: "plan.paidByCard" | "plan.paidByBank", values: Record<string, string>) => string;
}) {
  const paid = plan.amount_cents ?? (offer ? currentPriceCents(offer) : null);
  if (plan.status === "canceled" || paid === null) return null;
  return <p className="text-sm font-medium">{tb(plan.pay_method === "card" ? "plan.paidByCard" : "plan.paidByBank", { amount: usd(paid) })}</p>;
}

function AddressField({ name, label, value, required, autoComplete, maxLength = 200 }: {
  name: string; label: string; value?: string | null; required?: boolean; autoComplete: string; maxLength?: number;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input name={name} defaultValue={value ?? ""} required={required} autoComplete={autoComplete} maxLength={maxLength} className={inputClass} />
    </label>
  );
}
