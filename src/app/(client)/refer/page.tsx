// Refer and earn (/refer): the client's referral page (plan "Refer and
// earn"; Build spec flow 8). Stage 2: rewards are account CREDIT only.
//
// What it shows (the database decides what this person may read):
//   * their link and code (the code can be renamed; the old one keeps working)
//   * what they earn (the rule they follow: the client default, or their own)
//   * their reward credit, paid as credit; a note that cash comes later and
//     will be the Owner's choice (referrals.payout_choice)
//   * "Register a lead" (name, company, email, note) for the team to review
//   * their referrals by first name and status only, the rewards, and the
//     leads they registered (with the reason when one was declined)
// Needs referrals.share (Owner, Member). The page never shows a referred
// person's contact details: the database only hands over first names.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { portalUrl } from "@/lib/email/templates/layout";
import {
  getProgram, listLiveRules, listMyClaims, listMyReferrals, listMyRewards, referralCreditLeft, type RuleView,
} from "@/lib/referrals/queries";
import { registerLeadAction, renameCodeAction } from "@/lib/referrals/actions";
import { SITE_URL } from "@/lib/referrals/code";
import { Money, PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { ReferralForm } from "@/components/referrals/action-form";

export default async function ReferPage() {
  await guardPage("/refer");
  const t = await getTranslations("referrals.client");
  const format = await getFormatter();
  const org = await getCurrentOrg();
  const header = <PageHeader eyebrow={t("eyebrow")} title={t("title")} />;
  const note = (text: string) => <>{header}<Panel><p className="text-ink-2">{text}</p></Panel></>;

  if (!org) return note(t("noOrg"));
  if (!(await can("referrals.share", org.id))) return note(t("noAccess"));
  const program = await getProgram(org.id);
  if (!program) return note(t("noAccess"));
  if (program.status !== "active") return note(t("notActive"));

  const [referrals, rewards, claims, rules, credit, isOwner] = await Promise.all([
    listMyReferrals(org.id), listMyRewards(org.id), listMyClaims(program.referrer_id), listLiveRules(),
    referralCreditLeft(org.id), can("referrals.payout_choice", org.id),
  ]);
  // Their own custom rule if they have one, otherwise the client default.
  const rule = rules.find((r) => r.scope === "referrer") ?? rules.find((r) => r.scope === "client_default");
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const code = program.code ?? "";

  return (
    <>
      {header}
      <p className="mb-6 max-w-2xl text-ink-2">{t("intro")}</p>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          <Panel title={t("link.title")}>
            <dl className="flex flex-col gap-3 text-sm">
              <div>
                <dt className="text-ink-3">{t("link.site")}</dt>
                <dd className="break-all font-mono">{`${SITE_URL}/?ref=${code}`}</dd>
              </div>
              <div>
                <dt className="text-ink-3">{t("link.portal")}</dt>
                <dd className="break-all font-mono">{portalUrl(`/r/${code}`)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-ink-3">{t("link.clicks", { count: program.clicks })}</p>
            <ReferralForm action={renameCodeAction} submitLabel={t("link.rename")} successText={t("link.renamed")} className="mt-5 border-t border-hair pt-5">
              <input type="hidden" name="org" value={org.id} />
              <label className="flex flex-col gap-1 text-sm">
                {t("link.code")}
                <input name="code" defaultValue={code} required minLength={3} maxLength={32} pattern="[A-Za-z0-9_\-]{3,32}"
                  autoComplete="off" className={`${inputClass} font-mono`} />
              </label>
              <p className="text-xs text-ink-3">{t("link.codeHelp")}</p>
            </ReferralForm>
          </Panel>

          <Panel title={t("register.title")}>
            <p className="mb-4 text-sm text-ink-2">{t("register.help")}</p>
            <ReferralForm action={registerLeadAction} submitLabel={t("register.submit")} successText={t("register.done")} variant="primary">
              <input type="hidden" name="org" value={org.id} />
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm">{t("register.name")}
                  <input name="name" required maxLength={120} autoComplete="off" className={inputClass} /></label>
                <label className="flex flex-col gap-1 text-sm">{t("register.company")}
                  <input name="company" required maxLength={200} autoComplete="off" className={inputClass} /></label>
              </div>
              <label className="flex flex-col gap-1 text-sm">{t("register.email")}
                <input name="email" type="email" required maxLength={320} autoComplete="off" className={inputClass} /></label>
              <label className="flex flex-col gap-1 text-sm">{t("register.note")}
                <textarea name="note" maxLength={1000} rows={3} className={`${inputClass} py-2`} /></label>
            </ReferralForm>
          </Panel>

          <Panel title={t("referrals.title")}>
            <p className="mb-3 text-xs text-ink-3">{t("referrals.privacy")}</p>
            {referrals.length === 0 ? <p className="text-ink-2">{t("referrals.empty")}</p> : (
              <ul className="divide-y divide-hair">
                {referrals.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{r.first_name ?? t("referrals.someone")}</span>
                      <span className="block text-xs text-ink-3">
                        {date(r.joined_at)}
                        {r.reserved_until ? ` · ${t("referrals.reservedUntil", { date: date(r.reserved_until) })}` : ""}
                      </span>
                    </span>
                    <span className="text-sm text-ink-2">
                      {r.earned_cents > 0 && t("referrals.earned", { amount: money(r.earned_cents) })}
                      {r.earned_cents > 0 && r.pending_cents > 0 && " · "}
                      {r.pending_cents > 0 && t("referrals.pending", { amount: money(r.pending_cents) })}
                    </span>
                    <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{t(`referrals.status.${r.status}`)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="flex flex-col gap-6">
          <Panel title={t("credit.title")}>
            <p className="text-sm text-ink-3">{t("credit.balance")}</p>
            <p className="mt-1 text-3xl font-semibold"><Money cents={credit} /></p>
            <p className="mt-4 text-sm text-ink-2">{t("credit.form")}</p>
            <p className="mt-2 text-xs text-ink-3">{isOwner ? t("credit.cashLater") : t("credit.cashLaterMember")}</p>
          </Panel>

          {rule && <RatesPanel rule={rule} />}

          <Panel title={t("rewards.title")}>
            {rewards.length === 0 ? <p className="text-ink-2">{t("rewards.empty")}</p> : (
              <ul className="divide-y divide-hair">
                {rewards.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block">{t("rewards.line", { name: r.first_name ?? t("referrals.someone"), offer: r.offer_name ?? t("rewards.anyOffer") })}</span>
                      <span className="block text-xs text-ink-3">
                        {t(`rewards.status.${r.status}`)}{r.status === "pending" ? ` · ${t("rewards.payableOn", { date: date(r.payable_at) })}` : ""}
                      </span>
                    </span>
                    <Money cents={r.credit_cents ?? r.amount_cents} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {claims.length > 0 && (
            <Panel title={t("claims.title")}>
              <ul className="divide-y divide-hair">
                {claims.map((c) => (
                  <li key={c.id} className="py-3 text-sm">
                    <span className="flex items-center gap-3">
                      <span className="min-w-0 flex-1 font-medium">{c.name} · {c.company}</span>
                      <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{t(`claims.status.${c.status}`)}</span>
                    </span>
                    {c.decline_reason && <span className="mt-1 block text-xs text-ink-3">{t("claims.reason", { reason: c.decline_reason })}</span>}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

// The rates of the rule this company follows.
async function RatesPanel({ rule }: { rule: RuleView }) {
  const t = await getTranslations("referrals.client.rates");
  const format = await getFormatter();
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  return (
    <Panel title={t("title")}>
      <ul className="flex flex-col gap-2 text-sm">
        {rule.rates.map((r, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="text-ink-2">{r.offer_id === null ? t("other") : r.offer_name ?? "?"}</span>
            <span className="font-mono">
              {r.kind === "flat" ? t("flat", { amount: money(r.flat_cents ?? 0) }) : t("percent", { percent: (r.percent_bps ?? 0) / 100 })}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-col gap-1 text-xs text-ink-3">
        <p>{rule.duration === "months" ? t("months", { months: rule.months ?? 0 }) : t("firstPurchase")}</p>
        {rule.cap_cents && <p>{t("cap", { amount: money(rule.cap_cents) })}</p>}
        {rule.credit_bonus_percent && <p>{t("bonus", { percent: rule.credit_bonus_percent })}</p>}
        <p>{t("expenses")}</p>
        <p>{t("hold")}</p>
      </div>
    </Panel>
  );
}
