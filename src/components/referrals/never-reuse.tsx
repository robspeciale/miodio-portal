// "Never reuse this code": the codes a partner or customer stopped using,
// each with a way to ask that nobody else ever gets it. Used on /partner,
// /partner/referrals, /refer and /account/close. Shows nothing when there is
// no such code. The team answers on Affiliates > Program.
import { getTranslations } from "next-intl/server";
import { GROUNDS } from "@/lib/referrals/code";
import { listMyCodes } from "@/lib/referrals/program-queries";
import { askNeverReuseAction } from "@/lib/referrals/program-actions";
import { Panel, inputClass } from "@/components/billing/parts";
import { ReferralForm } from "./action-form";

type Props = {
  orgId: string | null;   // the customer's company, or null for a partner
  leaving?: boolean;      // on the closing page: also the code in use now
  panel?: boolean;        // in a panel of its own, or inside another box
};

export async function NeverReuse({ orgId, leaving = false, panel = false }: Props) {
  const codes = (await listMyCodes(orgId)).filter((c) => leaving || !c.in_use);
  if (codes.length === 0) return null;
  const t = await getTranslations("referrals.keep");
  const title = t(leaving ? "titleLeaving" : "title");
  const body = (
    <>
      <p className="text-sm text-ink-2">{t("help")}</p>
      <ul className="mt-2 divide-y divide-hair" data-testid="never-reuse">
        {codes.map((c) => (
          <li key={c.code} className="py-3 text-sm">
            <span className="break-all font-mono font-medium">{c.code}</span>
            {c.request ? (
              <span className={`block text-xs ${c.request === "approved" ? "text-ice" : "text-amber"}`}>
                {t(`state.${c.request}`)}{c.answer && ` ${t("answer", { reason: c.answer })}`}
              </span>
            ) : (
              <details>
                <summary className="min-h-11 cursor-pointer py-2 text-ice">{t("ask")}</summary>
                <ReferralForm action={askNeverReuseAction} submitLabel={t("send")} className="pt-2">
                  <input type="hidden" name="code" value={c.code} />
                  {orgId && <input type="hidden" name="org" value={orgId} />}
                  <fieldset>
                    <legend className="mb-2">{t("why")}</legend>
                    <div className="flex flex-wrap gap-2">
                      {GROUNDS.map((g) => (
                        <label key={g} className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-hair px-4 hover:border-ink-3 has-checked:border-blue has-checked:bg-blue has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-blue">
                          <input type="checkbox" name="ground" value={g} className="sr-only" />{t(`ground.${g}`)}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <label className="flex flex-col gap-1">{t("details")}
                    <textarea name="details" maxLength={1000} rows={3} className={`${inputClass} py-2`} /></label>
                </ReferralForm>
              </details>
            )}
          </li>
        ))}
      </ul>
    </>
  );
  return panel ? <Panel title={title}>{body}</Panel>
    : <div className="border-t border-hair pt-4"><h3 className="mb-2 font-medium">{title}</h3>{body}</div>;
}
