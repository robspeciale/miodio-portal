// Affiliates > Program (/team/affiliates/program): the rules of the partner
// and customer referral terms that the team carries out by hand.
//
//   * who accepted the current terms, for each program
//   * accounts being closed: what the holder confirmed, and "Done" when the
//     team finished the rest (projects, care plan, files)
//   * everything about referral codes: components/referrals/team-codes.tsx
//   * superadmins (rewards.manage): take one reward back (paid in error, or
//     fraud or a breach; always with a written reason), close an account,
//     and end a program
// Admins (affiliates.manage) see the lists. The database checks every step.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listAffiliates, listCompanies } from "@/lib/referrals/queries";
import { getProgramOverview, listRecentRewards } from "@/lib/referrals/program-queries";
import { closingDoneAction, endProgramAction, reverseRewardAction, teamCloseAction } from "@/lib/referrals/program-actions";
import { PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { TeamCodes } from "@/components/referrals/team-codes";
import { ReferralForm } from "@/components/referrals/action-form";
import { AffiliateTabs } from "@/components/partners/team-tabs";

export default async function ProgramPage() {
  await guardPage("/team/affiliates/program");
  const tr = await getTranslations("referrals.team");
  const t = await getTranslations("referrals.program");
  const format = await getFormatter();
  const [manage, rewards] = await Promise.all([can("affiliates.manage"), can("rewards.manage")]);
  const header = <><PageHeader eyebrow={tr("eyebrow")} title={tr("title")} /><AffiliateTabs current="program" /></>;
  if (!manage && !rewards) return <>{header}<Panel><p className="text-ink-2">{tr("noAccess")}</p></Panel></>;

  const [{ programs, closings }, people, companies, recent] = await Promise.all([
    getProgramOverview(), listAffiliates(), listCompanies(), rewards ? listRecentRewards() : [],
  ]);
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const nameOf = new Map(people.map((p) => [p.referrer_id, p.name ?? "?"]));
  const field = "flex flex-col gap-1 text-sm";

  return (
    <>
      {header}
      <div className="flex flex-col gap-6">
        <div className="grid gap-6 xl:grid-cols-2">
          {programs.map((p) => (
            <Panel key={p.type} title={t(`names.${p.type}`)}>
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <div><dt className="text-ink-3">{t("accepted")}</dt><dd className="text-2xl font-semibold">{p.accepted}</dd></div>
                <div><dt className="text-ink-3">{t("waiting")}</dt><dd className="text-2xl font-semibold">{p.waiting}</dd></div>
              </dl>
              <p className="mt-3 text-xs text-ink-3">{t("version", { version: p.version })}</p>
              {p.ended_at ? <p role="note" className="mt-4 text-sm text-amber">{t("ended", { date: date(p.ended_at) })}</p> : rewards && (
                <details className="mt-4 border-t border-hair pt-4">
                  <summary className="min-h-11 cursor-pointer text-sm font-medium">{t("end.title")}</summary>
                  <p className="my-3 text-sm text-ink-2">{t("end.help")}</p>
                  <ReferralForm action={endProgramAction} submitLabel={t("end.submit")} variant="danger">
                    <input type="hidden" name="type" value={p.type} />
                    <label className={field}>{t("note")}<input name="note" maxLength={1000} className={inputClass} /></label>
                    <label className={field}>{t("end.typed")}<input name="typed" required pattern="END" autoComplete="off" className={inputClass} /></label>
                  </ReferralForm>
                </details>
              )}
            </Panel>
          ))}
        </div>

        <Panel title={t("closings.title")}>
          {closings.length === 0 ? <p className="text-ink-2">{t("closings.empty")}</p> : (
            <ul className="divide-y divide-hair">
              {closings.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{c.name} · {t(`names.${c.kind}`)}</span>
                    <span className="block text-xs text-ink-3">
                      {date(c.confirmed_at)} · {c.side === "holder" ? t("closings.holder") : t(`reasons.${c.reason ?? "other"}`)} · {t(`closings.credit.${c.credit_result}`, { amount: money(c.balance_cents) })}
                    </span>
                    {c.note && <span className="mt-1 block text-ink-2">{c.note}</span>}
                  </span>
                  {c.done_at ? <span className="text-xs text-ink-3">{t("closings.done", { date: date(c.done_at) })}</span> : (
                    <ReferralForm action={closingDoneAction} submitLabel={t("closings.markDone")}>
                      <input type="hidden" name="closing" value={c.id} />
                    </ReferralForm>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {manage && <TeamCodes />}

        {rewards && (
          <>
            <Panel title={t("reverse.title")}>
              <p className="mb-4 text-sm text-ink-2">{t("reverse.help")}</p>
              {recent.length === 0 ? <p className="text-ink-2">{t("reverse.empty")}</p> : (
                <ul className="divide-y divide-hair">
                  {recent.map((r) => (
                    <li key={r.id} className="py-2 text-sm">
                      <details>
                        <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="min-w-0 flex-1">{nameOf.get(r.referrer_id) ?? "?"} · {r.referrals?.organizations?.name ?? "?"}</span>
                          <span className="text-xs text-ink-3">{date(r.created_at)} · {t(`reverse.status.${r.status}`)}</span>
                          <span className="font-mono">{money(r.amount_cents)}</span>
                        </summary>
                        <ReferralForm action={reverseRewardAction} submitLabel={t("reverse.submit")} variant="danger" className="py-3">
                          <input type="hidden" name="earning" value={r.id} />
                          <div className="grid gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
                            <label className={field}>{t("reason")}
                              <select name="reason" required defaultValue="" className={inputClass}>
                                <option value="" disabled>{t("pick")}</option>
                                <option value="error">{t("reverse.error")}</option>
                                <option value="fraud">{t("reverse.fraud")}</option>
                              </select></label>
                            <label className={field}>{t("what")}<input name="note" required maxLength={1000} className={inputClass} /></label>
                          </div>
                        </ReferralForm>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title={t("close.title")}>
              <p className="mb-4 text-sm text-ink-2">{t("close.help")}</p>
              <ReferralForm action={teamCloseAction} submitLabel={t("close.submit")} variant="danger">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className={field}>{t("close.account")}
                    <select name="account" required defaultValue="" className={inputClass}>
                      <option value="" disabled>{t("pick")}</option>
                      <optgroup label={t("close.companies")}>
                        {companies.filter((c) => c.status === "client").map((c) => <option key={c.id} value={`client:${c.id}`}>{c.name}</option>)}
                      </optgroup>
                      <optgroup label={t("close.partners")}>
                        {people.filter((p) => p.type === "partner" && p.status !== "removed").map((p) => <option key={p.referrer_id} value={`partner:${p.referrer_id}`}>{p.name ?? "?"}</option>)}
                      </optgroup>
                    </select></label>
                  <label className={field}>{t("reason")}
                    <select name="reason" required defaultValue="" className={inputClass}>
                      <option value="" disabled>{t("pick")}</option>
                      {(["fraud", "breach", "other"] as const).map((r) => <option key={r} value={r}>{t(`reasons.${r}`)}</option>)}
                    </select></label>
                </div>
                <label className={field}>{t("what")}<textarea name="note" required maxLength={1000} rows={2} className={`${inputClass} py-2`} /></label>
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" name="confirm" required className="mt-0.5 size-5 shrink-0 accent-blue" />
                  <span>{t("close.confirm")}</span>
                </label>
              </ReferralForm>
            </Panel>
          </>
        )}
      </div>
    </>
  );
}
