// Billing settings (/team/billing/settings), superadmins only:
//   * the sales tax switch (billing.settings). It can be turned ON only
//     when Stripe's tax settings report "active" and the superadmin ticks
//     that the state registrations are added in Stripe. Off at launch.
//   * the offer catalog (offers.manage): price, founding price, active and
//     Stripe tax code. Saving copies the offer to Stripe; a changed price
//     makes a NEW Stripe price, because Stripe prices cannot be edited.
import { currentPriceCents } from "@/lib/billing/founding";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getStripe, isBillingConfigured } from "@/lib/billing/config";
import { listOffers, salesTaxEnabled } from "@/lib/billing/queries";
import { saveOfferAction, setSalesTaxAction } from "@/lib/billing/team-actions";
import { NotSetUp, PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { ActionForm } from "@/components/billing/action-form";

export default async function BillingSettingsPage() {
  await guardPage("/team/billing/settings");
  const t = await getTranslations("billing.settings");
  const format = await getFormatter();
  const [taxRight, offersRight] = await Promise.all([can("billing.settings"), can("offers.manage")]);
  const back = <Link href="/team/billing" className="text-sm text-ink-2 hover:text-ink">← {t("back")}</Link>;
  const header = <div className="mt-4"><PageHeader eyebrow={t("eyebrow")} title={t("title")} /></div>;
  if (!taxRight && !offersRight) return <>{back}{header}<Panel><p className="text-ink-2">{t("noAccess")}</p></Panel></>;
  if (!isBillingConfigured()) return <>{back}{header}<NotSetUp /></>;

  const [taxOn, offers] = await Promise.all([salesTaxEnabled(), listOffers()]);
  // Stripe Tax's own status ("active" once its setup is finished).
  let stripeTaxStatus: string | null = null;
  if (taxRight) {
    try {
      stripeTaxStatus = (await getStripe().tax.settings.retrieve()).status;
    } catch {
      stripeTaxStatus = null;
    }
  }
  const dollars = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));

  return (
    <>
      {back}
      {header}
      <div className="flex flex-col gap-6">
        {taxRight && (
          <Panel title={t("tax.title")}>
            <p className="font-medium">{taxOn ? t("tax.on") : t("tax.off")}</p>
            <p className="mt-1 text-sm text-ink-2">{t("tax.stripeStatus", { status: stripeTaxStatus ?? t("tax.statusUnknown") })}</p>
            <p className="mt-1 text-xs text-ink-3">{t("tax.note")}</p>
            <ActionForm action={setSalesTaxAction} className="mt-4"
              submitLabel={taxOn ? t("tax.turnOff") : t("tax.turnOn")} variant={taxOn ? "danger" : "primary"}>
              <input type="hidden" name="enabled" value={taxOn ? "false" : "true"} />
              {!taxOn && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="confirm" className="mt-1" />
                  {t("tax.confirm")}
                </label>
              )}
            </ActionForm>
          </Panel>
        )}

        {offersRight && (
          <Panel title={t("offers.title")}>
            <p className="mb-4 text-sm text-ink-2">{t("offers.note")}</p>
            <ul className="flex flex-col gap-4">
              {offers.map((o) => (
                <li key={o.id} className="rounded-2xl border border-hair p-4">
                  <p className="font-medium">{o.name}</p>
                  <p className="mb-3 text-xs text-ink-3">
                    {o.key} · {o.stripe_price_id || (o.pricing === "quoted" && o.stripe_product_id) ? t("offers.synced") : t("offers.notSynced")}
                    {o.offer_type === "care_plan" ? ` · ${t("offers.perMonth")}` : ""}
                    {o.pricing === "listed" && o.list_price_cents !== null
                      ? ` · ${format.number(currentPriceCents(o)! / 100, { style: "currency", currency: "USD" })}` : ""}
                  </p>
                  <ActionForm action={saveOfferAction} submitLabel={t("offers.save")}>
                    <input type="hidden" name="offer" value={o.id} />
                    <input type="hidden" name="pricing" value={o.pricing} />
                    {o.pricing === "listed" ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex flex-col gap-1 text-sm">
                          {t("offers.listPrice")}
                          <input name="list_price" required inputMode="decimal" defaultValue={dollars(o.list_price_cents)} className={inputClass} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          {t("offers.foundingPrice")}
                          <input name="founding_price" inputMode="decimal" defaultValue={dollars(o.founding_price_cents)} className={inputClass} />
                        </label>
                      </div>
                    ) : <p className="text-sm text-ink-2">{t("offers.quoted")}</p>}
                    <label className="flex flex-col gap-1 text-sm">
                      {t("offers.taxCode")}
                      <input name="tax_code" defaultValue={o.tax_code ?? ""} placeholder="txcd_00000000" pattern="txcd_[0-9]{8}" className={inputClass} />
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="active" defaultChecked={o.active} />
                      {t("offers.active")}
                    </label>
                  </ActionForm>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </>
  );
}
