// The partner terms as shown in the portal (draft, waiting for attorney
// review; the same text is in docs/partner-terms.md). The applicant ticks
// "I accept" under it; the version accepted is stored with the application.
// Two rules come from the owner: say that you earn a commission, and no
// ads on the MioDio name.
import { getTranslations } from "next-intl/server";
import { PARTNER_TERMS_VERSION } from "@/lib/payouts/validate";

const SECTIONS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"] as const;

export async function PartnerTerms() {
  const t = await getTranslations("partners.terms");
  return (
    <section aria-labelledby="partner-terms" className="text-sm">
      <h3 id="partner-terms" className="font-medium">{t("title")}</h3>
      <p className="mt-1 text-xs text-amber">{t("draft", { version: PARTNER_TERMS_VERSION })}</p>
      <ol className="mt-3 flex max-h-72 list-decimal flex-col gap-2 overflow-y-auto rounded-xl border border-hair p-4 pl-8 text-ink-2">
        {SECTIONS.map((s) => <li key={s}>{t(s)}</li>)}
      </ol>
    </section>
  );
}
