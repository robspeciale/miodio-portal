// Ready wording for "I earn something when you buy", word for word from the
// program terms (partner 7.2, customer 7.2). Always English, like the terms.
// Shown in the toolkit and, for partners, right under their link.
import { getTranslations } from "next-intl/server";
import type { ProgramType } from "@/lib/referrals/terms/text";
import { CUSTOMER_DISCLOSURE, PARTNER_DISCLOSURES } from "@/lib/referrals/terms/versions";

export async function SampleDisclosures({ program }: { program: ProgramType }) {
  const t = await getTranslations("referrals.disclosures");
  const samples = program === "partner" ? PARTNER_DISCLOSURES : [{ where: null, words: CUSTOMER_DISCLOSURE }];
  return (
    <>
      <p className="text-sm text-ink-2">{t(program === "partner" ? "partnerHelp" : "clientHelp")}</p>
      <ul lang="en" className="mt-3 flex flex-col gap-3 text-sm">
        {samples.map((s) => (
          <li key={s.words}>
            {s.where && <span className="block text-ink-3">{s.where}</span>}
            <span>“{s.words}”</span>
          </li>
        ))}
      </ul>
    </>
  );
}
