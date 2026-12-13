// The W-9 form (US tax form) a referrer signs before a first cash payout.
// Folded away under a "details" toggle; when a W-9 is already on file the
// toggle says that signing again replaces it.
//
// The fields follow the IRS form (Rev. March 2024): name, business name,
// tax classification, address, tax ID (SSN or EIN) and the certification
// with a typed signature. taxFormAction checks every field again, seals the
// tax ID before it is stored, and the database keeps only its last 4
// digits in view (src/lib/payouts/tax-forms.ts).
import { getTranslations } from "next-intl/server";
import { inputClass } from "@/components/billing/parts";
import { taxFormAction } from "@/lib/payouts/actions";
import { TAX_CLASSES } from "@/lib/payouts/validate";
import { PartnerForm } from "./action-form";

export async function W9Form({ referrerId, replace }: { referrerId: string; replace: boolean }) {
  const t = await getTranslations("partners.w9");
  const field = "flex flex-col gap-1 text-sm";
  return (
    <details className="mt-5 border-t border-hair pt-5">
      <summary className="min-h-11 cursor-pointer text-sm font-medium">{replace ? t("replace") : t("title")}</summary>
      <p className="mt-3 text-xs text-ink-3">{t("intro")}</p>
      <PartnerForm action={taxFormAction} submitLabel={t("submit")} successText={t("done")} variant="primary" className="mt-4">
        <input type="hidden" name="referrer" value={referrerId} />
        <label className={field}>{t("legalName")}
          <input name="legal_name" required maxLength={200} autoComplete="name" className={inputClass} /></label>
        <label className={field}>{t("businessName")}
          <input name="business_name" maxLength={200} autoComplete="organization" className={inputClass} /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={field}>{t("classification")}
            <select name="tax_classification" required defaultValue="individual" className={inputClass}>
              {TAX_CLASSES.map((c) => <option key={c} value={c}>{t(`classes.${c}`)}</option>)}
            </select></label>
          <label className={field}>{t("other")}
            <input name="classification_other" maxLength={100} className={inputClass} /></label>
        </div>
        <label className={field}>{t("address1")}
          <input name="address_line1" required maxLength={200} autoComplete="address-line1" className={inputClass} /></label>
        <label className={field}>{t("address2")}
          <input name="address_line2" maxLength={200} autoComplete="address-line2" className={inputClass} /></label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={field}>{t("city")}
            <input name="city" required maxLength={100} autoComplete="address-level2" className={inputClass} /></label>
          <label className={field}>{t("state")}
            <input name="state" required minLength={2} maxLength={2} pattern="[A-Za-z]{2}" autoComplete="address-level1" className={`${inputClass} uppercase`} /></label>
          <label className={field}>{t("zip")}
            <input name="postal_code" required pattern="\d{5}(-\d{4})?" autoComplete="postal-code" className={inputClass} /></label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={field}>{t("tinType")}
            <select name="tin_type" required defaultValue="ssn" className={inputClass}>
              <option value="ssn">{t("ssn")}</option>
              <option value="ein">{t("ein")}</option>
            </select></label>
          <label className={field}>{t("tin")}
            <input name="tin" required inputMode="numeric" autoComplete="off" maxLength={11} pattern="[0-9\- ]{9,11}" className={`${inputClass} font-mono`} /></label>
        </div>
        <label className="flex items-start gap-2 text-xs text-ink-2">
          <input type="checkbox" name="certify" required className="mt-0.5" />
          <span>{t("certify")}</span>
        </label>
        <label className={field}>{t("signName")}
          <input name="signed_name" required maxLength={200} autoComplete="off" className={inputClass} /></label>
      </PartnerForm>
    </details>
  );
}
