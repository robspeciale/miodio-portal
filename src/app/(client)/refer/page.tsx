// Refer and earn (/refer): the customer referral program. Rewards are
// account CREDIT only, never cash (MioDio Customer Referral Terms).
//
// What it shows (the database decides what this person may read):
//   * before joining: the full terms with a checkbox, for the company's
//     Owner; everyone else is told to ask the Owner, and a company that is
//     not a customer yet is pointed to the partner program
//   * their link and code, only after the current terms are accepted (the
//     code can be renamed; the old one keeps working)
//   * what they earn (the client default, or their own rule) and the credit
//     they have left, with its last day once a notice was sent
//   * "Register a lead" (name, company, email, note) for the team to review
//   * their referrals by first name and status only, the rewards, and the
//     leads they registered (with the reason when one was declined)
// Needs referrals.share (Owner, Member). The page never shows a referred
// person's contact details or what they bought.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { portalUrl } from "@/lib/email/templates/layout";
import {
  getProgram, listLiveRules, listMyClaims, listMyReferrals, listMyRewards, referralCreditLeft,
} from "@/lib/referrals/queries";
import { acceptReferralTermsAction, registerLeadAction, renameCodeAction } from "@/lib/referrals/actions";
import { SITE_URL } from "@/lib/referrals/code";
import { Money, PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { ReferralForm } from "@/components/referrals/action-form";
import { RatesPanel } from "@/components/referrals/rates-panel";
import { ProgramTermsField, ProgramTermsLink } from "@/components/referrals/program-terms";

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

  const joined = program.referrer_id !== null;
  // New referrals count only now: accepted the current terms, not paused,
  // and the program is still running.
  const open = joined && program.accepted && program.running && program.status === "active";
  const [referrals, rewards, claims, rules, credit] = await Promise.all([
    joined ? listMyReferrals(org.id) : [], joined ? listMyRewards(org.id) : [],
    program.referrer_id ? listMyClaims(program.referrer_id) : [], listLiveRules(), referralCreditLeft(org.id),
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
      {!program.running && <p role="note" className="mb-6 text-sm text-amber">{t("join.ended")}</p>}
      {program.running && program.status !== "active" && <p role="note" className="mb-6 text-sm text-amber">{t("notActive")}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          {program.running && program.status === "active" && !program.accepted && (
            <Panel title={joined ? t("join.again") : t("join.title")}>
              {!program.is_customer ? (
                <p className="text-sm text-ink-2">
                  {t("join.customersOnly")}{" "}
                  <Link href="/partner" className="text-ice hover:underline">{t("join.partnerLink")}</Link>
                </p>
              ) : !program.can_accept ? <p className="text-sm text-ink-2">{t("join.ownerOnly")}</p> : (
                <>
                  <p className="mb-4 text-sm text-ink-2">{joined ? t("join.againHelp") : t("join.help")}</p>
                  <ReferralForm action={acceptReferralTermsAction} submitLabel={t("join.submit")} variant="primary">
                    <input type="hidden" name="org" value={org.id} />
                    <ProgramTermsField program="client" />
                  </ReferralForm>
                </>
              )}
            </Panel>
          )}

          {open && <Panel title={t("link.title")}>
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
          </Panel>}

          {open && <Panel title={t("register.title")}>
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
          </Panel>}

          {joined && <Panel title={t("referrals.title")}>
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
          </Panel>}
        </div>

        <div className="flex flex-col gap-6">
          <Panel title={t("credit.title")}>
            <p className="text-sm text-ink-3">{t("credit.balance")}</p>
            <p className="mt-1 text-3xl font-semibold"><Money cents={credit.cents} /></p>
            <p className="mt-2 text-xs text-ink-3">{t("credit.form")}</p>
            {credit.endsAt && <p role="note" className="mt-2 text-sm text-amber">{t("credit.endsOn", { date: date(credit.endsAt) })}</p>}
          </Panel>

          {rule && <RatesPanel rule={rule} program="client" />}

          {joined && <Panel title={t("rewards.title")}>
            {rewards.length === 0 ? <p className="text-ink-2">{t("rewards.empty")}</p> : (
              <ul className="divide-y divide-hair">
                {rewards.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block">{t("rewards.line", { name: r.first_name ?? t("referrals.someone") })}</span>
                      <span className="block text-xs text-ink-3">
                        {t(`rewards.status.${r.status}`)}{r.status === "pending" ? ` · ${t("rewards.payableOn", { date: date(r.payable_at) })}` : ""}
                      </span>
                    </span>
                    <Money cents={r.credit_cents ?? r.amount_cents} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>}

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

          {program.accepted && <ProgramTermsLink program="client" />}
          {program.can_accept && <p className="text-sm"><Link href="/account/close" className="text-ink-3 hover:underline">{t("closeLink")}</Link></p>}
        </div>
      </div>
    </>
  );
}
