// The partner program (/partner): the partner's own area (MioDio Partner
// Program Terms).
//
// Who sees what:
//   * not a partner yet: the application form with the full terms and the
//     checkbox, or where their application stands
//   * a partner who has not accepted the CURRENT terms: the terms to accept
//     first; no link, and no new rewards, until then
//   * a partner: their link and code (they can choose the code), "Register a
//     lead", the latest five people they referred (the rest are on
//     /partner/referrals) by FIRST NAME and CITY with what each bought,
//     their rewards with a cash-or-credit choice for each one, the rates
//     they earn, the leads they registered, and "How you are paid"
//   * a paused or removed partner: a note, and still the rewards and
//     payouts they earned
// The database decides what a partner may read: never a referred
// company's contact details, invoices or other client rows (tests/db/
// partners.test.ts). Team members are sent to their dashboard (route-for).
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { portalUrl } from "@/lib/email/templates/layout";
import { SITE_URL } from "@/lib/referrals/code";
import { listLiveRules, listMyClaims } from "@/lib/referrals/queries";
import {
  getPartnerProgram, getPayoutSettings, getReferrerMoney, listPartnerReferrals, listPartnerRewards, myLatestApplication,
} from "@/lib/payouts/queries";
import { applyAction, chooseRewardAction, partnerAcceptTermsAction, partnerRegisterAction } from "@/lib/payouts/actions";
import { PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { PartnerForm } from "@/components/partners/action-form";
import { ProgramTermsField, ProgramTermsLink } from "@/components/referrals/program-terms";
import { NeverReuse } from "@/components/referrals/never-reuse";
import { CodePicker } from "@/components/referrals/code-picker";
import { PayoutPanel } from "@/components/partners/payout-panel";
import { SampleDisclosures } from "@/components/referrals/disclosures";
import { RatesPanel } from "@/components/referrals/rates-panel";

// How many referrals the dashboard lists; /partner/referrals has them all.
const LATEST = 5;

export default async function PartnerPage() {
  await guardPage("/partner");
  const program = await getPartnerProgram();
  if (!program) return <ApplyView />;

  const t = await getTranslations("partners");
  const header = <PageHeader eyebrow={t("dashboard.eyebrow")} title={t("dashboard.title")} />;
  const active = program.status === "active";
  // New referrals count only now: accepted the current terms, not paused or
  // removed, and the program is still running.
  const open = active && program.accepted && program.running;

  const format = await getFormatter();
  const [referrals, rewards, claims, rules, money, settings] = await Promise.all([
    listPartnerReferrals(), listPartnerRewards(), listMyClaims(program.referrer_id), listLiveRules(),
    getReferrerMoney(program.referrer_id), getPayoutSettings(),
  ]);
  // Their own custom rule if they have one, otherwise the partner default.
  const rule = rules.find((r) => r.scope === "referrer") ?? rules.find((r) => r.scope === "partner_default");
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const code = program.code ?? "";

  return (
    <>
      {header}
      {!active && <p role="note" className="mb-6 text-sm text-amber">{program.status === "paused" ? t("apply.paused") : t("apply.removed")}</p>}
      {active && !program.running && <p role="note" className="mb-6 text-sm text-amber">{t("dashboard.ended")}</p>}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          {active && program.running && !program.accepted && (
            <Panel title={t("dashboard.acceptTitle")}>
              <p className="mb-4 text-sm text-ink-2">{t("dashboard.acceptHelp")}</p>
              <PartnerForm action={partnerAcceptTermsAction} submitLabel={t("dashboard.acceptSubmit")} variant="primary">
                <ProgramTermsField program="partner" />
              </PartnerForm>
            </Panel>
          )}

          {open && <Panel title={t("dashboard.linkTitle")}>
            <dl className="flex flex-col gap-3 text-sm">
              <div><dt className="text-ink-3">{t("dashboard.site")}</dt><dd className="break-all font-mono">{`${SITE_URL}/?ref=${code}`}</dd></div>
              <div><dt className="text-ink-3">{t("dashboard.portal")}</dt><dd className="break-all font-mono">{portalUrl(`/r/${code}`)}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-ink-3">{t("dashboard.clicks", { count: program.clicks })}</p>
            <p className="mt-2 text-xs text-amber">{t("dashboard.disclosure")}</p>
            <details className="mt-2 text-sm">
              <summary className="min-h-11 cursor-pointer py-2 text-ice">{t("dashboard.samples")}</summary>
              <div className="pb-2"><SampleDisclosures program="partner" /></div>
            </details>
            <CodePicker code={code} org={null} links={[`${SITE_URL}/?ref=`, portalUrl("/r/")]} />
          </Panel>}
          <NeverReuse orgId={null} panel />

          {open && <Panel title={t("dashboard.registerTitle")}>
            <p className="mb-4 text-sm text-ink-2">{t("dashboard.registerHelp")}</p>
            <PartnerForm action={partnerRegisterAction} submitLabel={t("dashboard.registerSubmit")} successText={t("dashboard.registerDone")} variant="primary">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm">{t("dashboard.registerName")}
                  <input name="name" required maxLength={120} autoComplete="off" className={inputClass} /></label>
                <label className="flex flex-col gap-1 text-sm">{t("dashboard.registerCompany")}
                  <input name="company" required maxLength={200} autoComplete="off" className={inputClass} /></label>
              </div>
              <label className="flex flex-col gap-1 text-sm">{t("dashboard.registerEmail")}
                <input name="email" type="email" required maxLength={320} autoComplete="off" className={inputClass} /></label>
              <label className="flex flex-col gap-1 text-sm">{t("dashboard.registerNote")}
                <textarea name="note" maxLength={1000} rows={3} className={`${inputClass} py-2`} /></label>
            </PartnerForm>
          </Panel>}

          <Panel title={t("dashboard.referralsTitle")}>
            <p className="mb-3 text-xs text-ink-3">{t("dashboard.referralsPrivacy")}</p>
            {referrals.length === 0 ? <p className="text-ink-2">{t("dashboard.referralsEmpty")}</p> : (
              <ul className="divide-y divide-hair">
                {referrals.slice(0, LATEST).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">
                        {r.first_name ?? t("dashboard.someone")} · <span className="font-normal text-ink-2">{r.city ?? t("dashboard.noCity")}</span>
                      </span>
                      <span className="block text-xs text-ink-3">
                        {date(r.joined_at)} · {r.bought.length ? t("dashboard.bought", { list: r.bought.join(", ") })
                          // Custom work has no name in the catalog, so the list is empty. A reward still proves a purchase.
                          : t(r.on_hold_cents + r.payable_cents + r.paid_cents > 0 ? "dashboard.boughtOther" : "dashboard.boughtNothing")}
                      </span>
                    </span>
                    <span className="text-sm text-ink-2">
                      {([["onHold", r.on_hold_cents], ["payable", r.payable_cents], ["paid", r.paid_cents]] as const)
                        .filter(([, cents]) => cents > 0).map(([key, cents]) => t(`dashboard.${key}`, { amount: usd(cents) })).join(" · ")}
                    </span>
                    <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{t(`status.${r.status}`)}</span>
                  </li>
                ))}
              </ul>
            )}
            {referrals.length > 0 && (
              <p className="mt-3"><Link href="/partner/referrals" className="inline-flex min-h-11 items-center text-sm text-ice hover:underline">
                {referrals.length > LATEST ? t("dashboard.seeAll", { count: referrals.length }) : t("dashboard.seeTable")}</Link></p>
            )}
          </Panel>

          <Panel title={t("dashboard.rewardsTitle")}>
            {rewards.length === 0 ? <p className="text-ink-2">{t("dashboard.rewardsEmpty")}</p> : (
              <ul className="divide-y divide-hair">
                {rewards.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block">{t("dashboard.rewardLine", { name: r.first_name ?? t("dashboard.someone"), offer: r.offer_name ?? t("dashboard.anyOffer") })}</span>
                      <span className="block text-xs text-ink-3">
                        {t(`status.${r.status}`)}{r.status === "pending" ? ` · ${t("dashboard.payableOn", { date: date(r.payable_at) })}` : ""}
                      </span>
                    </span>
                    <span className="font-mono">{usd(r.credit_cents ?? r.amount_cents)}</span>
                    {r.form && r.status === "paid" && <span className="text-xs text-ink-3">{t(`dashboard.choice.${r.form}`)}</span>}
                    {r.can_choose && (
                      <details className="w-full">
                        <summary className="min-h-11 cursor-pointer py-2 text-ice">
                          {t("dashboard.choice.title", { now: t(`dashboard.choice.${r.chosen_form ?? "none"}`) })}
                        </summary>
                        <PartnerForm action={chooseRewardAction} submitLabel={t("dashboard.choice.save")} className="pb-3">
                          <input type="hidden" name="earning" value={r.id} />
                          <fieldset className="flex flex-col gap-2">
                            <legend className="sr-only">{t("dashboard.choice.legend")}</legend>
                            <label className="flex min-h-11 items-center gap-3">
                              <input type="radio" name="form" value="cash" required disabled={!program.w9_on_file} defaultChecked={r.chosen_form === "cash"} className="size-5 accent-blue" />
                              <span>{t("dashboard.choice.cash")}{!program.w9_on_file && <span className="block text-xs text-ink-3">{program.us_person === false ? t("dashboard.choice.cashNotUs") : t("dashboard.choice.cashNeedsW9")}</span>}</span>
                            </label>
                            <label className="flex min-h-11 items-center gap-3">
                              <input type="radio" name="form" value="credit" required defaultChecked={r.chosen_form === "credit"} className="size-5 accent-blue" />
                              <span>{t("dashboard.choice.credit")}</span>
                            </label>
                          </fieldset>
                          <p className="text-xs text-amber">{t("dashboard.choice.final")}</p>
                        </PartnerForm>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="flex flex-col gap-6">
          {money && <PayoutPanel referrerId={program.referrer_id} money={money} settings={settings} usPerson={program.us_person} />}
          {rule && <RatesPanel rule={rule} program="partner" />}
          {claims.length > 0 && (
            <Panel title={t("dashboard.claimsTitle")}>
              <ul className="divide-y divide-hair">
                {claims.map((c) => (
                  <li key={c.id} className="py-3 text-sm">
                    <span className="flex items-center gap-3">
                      <span className="min-w-0 flex-1 font-medium">{c.name} · {c.company}</span>
                      <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{t(`status.${c.status as "in_review"}`)}</span>
                    </span>
                    {c.decline_reason && <span className="mt-1 block text-xs text-ink-3">{t("dashboard.claimReason", { reason: c.decline_reason })}</span>}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {program.accepted && <ProgramTermsLink program="partner" />}
          {active && <p className="text-sm"><Link href="/account/close" className="text-ink-3 hover:underline">{t("dashboard.closeLink")}</Link></p>}
        </div>
      </div>
    </>
  );
}

// Not a partner (yet): where the application stands, and the form.
async function ApplyView() {
  const t = await getTranslations("partners.apply");
  const app = await myLatestApplication();
  const header = <PageHeader eyebrow={t("eyebrow")} title={t("title")} />;
  if (app?.status === "in_review") return <>{header}<Panel><p className="text-ink-2">{t("waiting")}</p></Panel></>;
  return (
    <>
      {header}
      <p className="mb-6 max-w-2xl text-ink-2">{t("intro")}</p>
      <Panel>
        {app?.status === "declined" && (
          <p role="note" className="mb-4 text-sm text-amber">
            {t("declined", { reason: app.decline_reason ?? "" })} {t("again")}
          </p>
        )}
        <PartnerForm action={applyAction} submitLabel={t("submit")} successText={t("done")} variant="primary">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">{t("name")}
              <input name="name" required maxLength={120} autoComplete="name" className={inputClass} /></label>
            <label className="flex flex-col gap-1 text-sm">{t("brand")}
              <input name="brand" maxLength={100} autoComplete="organization" className={inputClass} /></label>
          </div>
          <label className="flex flex-col gap-1 text-sm">{t("website")}
            <input name="website" type="url" maxLength={300} className={inputClass} /></label>
          <label className="flex flex-col gap-1 text-sm">{t("promotion")}
            <textarea name="promotion" maxLength={1000} rows={3} className={`${inputClass} py-2`} /></label>
          <ProgramTermsField program="partner" />
        </PartnerForm>
      </Panel>
    </>
  );
}
