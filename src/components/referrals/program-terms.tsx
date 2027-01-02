// A referral program's full terms in a box that scrolls, with the required
// checkbox right under it. The box starts unticked. The wording comes from
// src/lib/referrals/terms and is always shown in English, because those are
// the words the person agrees to and the words the database saves.
import { getTranslations } from "next-intl/server";
import { LegalText } from "@/components/agreements/legal-text";
import { programTerms, type ProgramType } from "@/lib/referrals/terms/text";
import { CUSTOMER_CHECKBOX, CUSTOMER_TERMS_VERSION, PARTNER_CHECKBOX, PARTNER_TERMS_VERSION } from "@/lib/referrals/terms/versions";

export async function ProgramTermsField({ program }: { program: ProgramType }) {
  const t = await getTranslations("referrals.terms");
  const partner = program === "partner";
  return (
    <>
      {/* tabIndex: people using only a keyboard can scroll the box too. */}
      <div role="region" aria-label={t(program)} tabIndex={0} lang="en"
        className="max-h-96 overflow-y-auto rounded-xl border border-hair p-4 sm:p-5">
        <LegalText source={programTerms(program)} />
      </div>
      {/* Sent along so a page that was open while the terms changed is refused. */}
      <input type="hidden" name="version" value={partner ? PARTNER_TERMS_VERSION : CUSTOMER_TERMS_VERSION} />
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <input type="checkbox" name="accept" required className="mt-0.5 size-5 shrink-0 accent-blue" />
        <span lang="en">{partner ? PARTNER_CHECKBOX : CUSTOMER_CHECKBOX}</span>
      </label>
    </>
  );
}

// The terms to read again later, folded away.
export async function ProgramTermsLink({ program }: { program: ProgramType }) {
  const t = await getTranslations("referrals.terms");
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer font-medium text-ink-2">{t("read")}</summary>
      <div lang="en" className="mt-2"><LegalText source={programTerms(program)} /></div>
    </details>
  );
}
