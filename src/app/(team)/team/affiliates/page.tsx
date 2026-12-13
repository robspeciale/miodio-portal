// Affiliates (/team/affiliates): the team's referral screen (plan
// "Affiliates"; Build spec flow 8). Stage 2: client referrals that earn
// credit. Stage 3 adds the Partners and Payouts tabs (their own pages under
// /team/affiliates/) and the cash payout amounts in the settings panel.
//
// Who sees what (each part is also guarded by its database function):
//   affiliates.manage (admins, superadmins): the list of everyone who can
//     refer with what they brought in, the registered-leads queue (approve /
//     decline with a reason), reservations (renew), review holds, and
//     "Referred by" on any lead or client.
//   rewards.manage (superadmins): change the default rates, one person's or
//     many people's (with a preview), and the program settings.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import {
  getReferralSettings, listAffiliates, listClaims, listCompanies, listLiveRules, listRateOffers, listReferrals, type RuleView,
} from "@/lib/referrals/queries";
import {
  renewReservationAction, resolveHoldAction, reviewClaimAction, rewardChangeAction, saveReferralSettingsAction, setReferrerAction,
} from "@/lib/referrals/team-actions";
import { PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { ReferralForm } from "@/components/referrals/action-form";
import { RewardChangeForm, type RulePrefill } from "@/components/referrals/reward-change-form";
import { AffiliateTabs } from "@/components/partners/team-tabs";

export default async function AffiliatesPage() {
  await guardPage("/team/affiliates");
  const t = await getTranslations("referrals.team");
  const tp = await getTranslations("partners.team");
  const format = await getFormatter();
  const [manage, rewards] = await Promise.all([can("affiliates.manage"), can("rewards.manage")]);
  const header = <PageHeader eyebrow={t("eyebrow")} title={t("title")} />;
  if (!manage && !rewards) return <>{header}<Panel><p className="text-ink-2">{t("noAccess")}</p></Panel></>;

  const [people, claims, referrals, companies, rules, offers, settings] = await Promise.all([
    listAffiliates(), listClaims(), listReferrals(), listCompanies(), listLiveRules(), listRateOffers(), getReferralSettings(),
  ]);
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const nameOf = (referrerId: string) => people.find((p) => p.referrer_id === referrerId)?.name ?? "?";
  const waiting = claims.filter((c) => c.status === "in_review");
  const reviewed = claims.filter((c) => c.status !== "in_review").slice(0, 10);
  const reserved = referrals.filter((r) => r.attribution === "registered" && (r.status === "reserved" || r.status === "ended")).slice(0, 50);
  const held = referrals.filter((r) => r.status === "held");
  const liveByOrg = new Map(referrals.filter((r) => r.status !== "ended").map((r) => [r.org_id, r.referrer_id]));
  const clientDefault = rules.find((r) => r.scope === "client_default");

  return (
    <>
      {header}
      <AffiliateTabs current="overview" />
      <div className="flex flex-col gap-6">
        <Panel title={t("people.title")}>
          {people.length === 0 ? <p className="text-ink-2">{t("people.empty")}</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-ink-3">
                  <tr>
                    <th className="py-2 pr-3 font-medium">{t("people.name")}</th>
                    <th className="py-2 pr-3 font-medium">{t("people.type")}</th>
                    <th className="py-2 pr-3 font-medium">{t("people.rates")}</th>
                    <th className="py-2 pr-3 font-medium">{t("people.form")}</th>
                    <th className="py-2 pr-3 font-medium">{t("people.clicks")}</th>
                    <th className="py-2 pr-3 font-medium">{t("people.referrals")}</th>
                    <th className="py-2 pr-3 font-medium">{t("people.brought")}</th>
                    <th className="py-2 font-medium">{t("people.rewards")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hair">
                  {people.map((p) => (
                    <tr key={p.referrer_id}>
                      <td className="py-2 pr-3">{p.name}{p.status !== "active" ? ` (${t(`people.statuses.${p.status as "paused"}`)})` : ""}</td>
                      <td className="py-2 pr-3">{t(`people.types.${p.type}`)}</td>
                      <td className="py-2 pr-3">{p.custom ? t("people.custom") : t("people.default")}</td>
                      <td className="py-2 pr-3">{t(`people.forms.${p.reward_form as "credit"}`)}</td>
                      <td className="py-2 pr-3 font-mono">{p.clicks}</td>
                      <td className="py-2 pr-3 font-mono">{p.referrals} / {p.clients}</td>
                      <td className="py-2 pr-3 font-mono">{money(p.revenue_cents)}</td>
                      <td className="py-2 font-mono">{money(p.earned_cents)} / {money(p.paid_cents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title={t("rules.title")}>
          <p className="mb-4 text-xs text-ink-3">{t("rules.superOnly")}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {rules.map((r) => <RuleCard key={r.id} rule={r} name={r.referrer_id ? nameOf(r.referrer_id) : null} />)}
          </div>
          {rewards && (
            <div className="mt-6 border-t border-hair pt-6">
              <h3 className="mb-4 font-medium">{t("change.title")}</h3>
              <RewardChangeForm action={rewardChangeAction} offers={offers} prefill={prefillFrom(clientDefault, offers)}
                people={people.map((p) => ({ id: p.referrer_id, name: p.name ?? "?", custom: p.custom }))} />
            </div>
          )}
        </Panel>

        {manage && (
          <>
            <Panel title={t("claims.title")}>
              {waiting.length === 0 ? <p className="text-ink-2">{t("claims.empty")}</p> : (
                <ul className="divide-y divide-hair">
                  {waiting.map((c) => (
                    <li key={c.id} className="flex flex-col gap-3 py-4 text-sm">
                      <div>
                        <p className="font-medium">{c.name} · {c.company} · <span className="font-mono">{c.email}</span></p>
                        <p className="text-xs text-ink-3">{t("claims.by", { name: nameOf(c.referrer_id) })} · {date(c.created_at)}</p>
                        {c.note && <p className="mt-1 text-ink-2">{c.note}</p>}
                        {c.same_domain && <p className="mt-1 text-amber">{t("claims.sameDomain")}</p>}
                      </div>
                      <div className="flex flex-wrap items-start gap-4">
                        <ReferralForm action={reviewClaimAction} submitLabel={t("claims.approve")} variant="primary">
                          <input type="hidden" name="claim" value={c.id} />
                          <input type="hidden" name="decision" value="approve" />
                        </ReferralForm>
                        <ReferralForm action={reviewClaimAction} submitLabel={t("claims.decline")} variant="danger" className="min-w-64 flex-1">
                          <input type="hidden" name="claim" value={c.id} />
                          <input type="hidden" name="decision" value="decline" />
                          <input name="reason" maxLength={300} placeholder={t("claims.reason")} aria-label={t("claims.reason")} className={inputClass} />
                        </ReferralForm>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {reviewed.length > 0 && (
                <div className="mt-4 border-t border-hair pt-4 text-sm">
                  <p className="mb-2 text-xs text-ink-3">{t("claims.recent")}</p>
                  <ul className="flex flex-col gap-1">
                    {reviewed.map((c) => (
                      <li key={c.id} className="text-ink-2">{c.company} · {c.status}{c.decline_reason ? ` · ${c.decline_reason}` : ""}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Panel>

            <div className="grid gap-6 lg:grid-cols-2">
              <Panel title={t("reservations.title")}>
                {reserved.length === 0 ? <p className="text-ink-2">{t("reservations.empty")}</p> : (
                  <ul className="divide-y divide-hair text-sm">
                    {reserved.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium">{r.organizations?.name ?? "?"}</span>
                          <span className="block text-xs text-ink-3">
                            {nameOf(r.referrer_id)} · {r.status === "reserved" && r.reserved_until ? t("reservations.until", { date: date(r.reserved_until) }) : t("reservations.ended")}
                          </span>
                        </span>
                        <ReferralForm action={renewReservationAction} submitLabel={t("reservations.renew")}>
                          <input type="hidden" name="referral" value={r.id} />
                        </ReferralForm>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel title={t("holds.title")}>
                {held.length === 0 ? <p className="text-ink-2">{t("holds.empty")}</p> : (
                  <ul className="divide-y divide-hair text-sm">
                    {held.map((r) => (
                      <li key={r.id} className="flex flex-col gap-2 py-3">
                        <span className="font-medium">{r.organizations?.name ?? "?"} · {nameOf(r.referrer_id)}</span>
                        <span className="text-xs text-ink-3">{t("holds.why")}</span>
                        <div className="flex flex-wrap gap-3">
                          <ReferralForm action={resolveHoldAction} submitLabel={t("holds.keep")}>
                            <input type="hidden" name="referral" value={r.id} /><input type="hidden" name="keep" value="true" />
                          </ReferralForm>
                          <ReferralForm action={resolveHoldAction} submitLabel={t("holds.end")} variant="danger">
                            <input type="hidden" name="referral" value={r.id} /><input type="hidden" name="keep" value="false" />
                          </ReferralForm>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>

            <Panel title={t("referredBy.title")}>
              <p className="mb-4 text-sm text-ink-2">{t("referredBy.help")}</p>
              <ul className="divide-y divide-hair text-sm">
                {companies.map((c) => (
                  <li key={c.id} className="py-2">
                    <ReferralForm action={setReferrerAction} submitLabel={t("referredBy.save")} className="sm:flex-row sm:items-center">
                      <input type="hidden" name="org" value={c.id} />
                      <span className="min-w-0 flex-1">{c.name} <span className="text-xs text-ink-3">({c.status})</span></span>
                      <select name="referrer" defaultValue={liveByOrg.get(c.id) ?? ""} aria-label={t("referredBy.referrer")} className={`${inputClass} sm:w-64`}>
                        <option value="">{t("referredBy.none")}</option>
                        {people.filter((p) => p.status === "active").map((p) => <option key={p.referrer_id} value={p.referrer_id}>{p.name}</option>)}
                      </select>
                    </ReferralForm>
                  </li>
                ))}
              </ul>
            </Panel>
          </>
        )}

        {rewards && (
          <Panel title={t("settings.title")}>
            <ReferralForm action={saveReferralSettingsAction} submitLabel={t("settings.save")}>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-sm">{t("settings.cookie")}
                  <input name="cookie_days" type="number" min={1} max={365} defaultValue={settings.cookie_days} className={inputClass} /></label>
                <label className="flex flex-col gap-1 text-sm">{t("settings.reservation")}
                  <input name="reservation_days" type="number" min={1} max={365} defaultValue={settings.reservation_days} className={inputClass} /></label>
                <label className="flex flex-col gap-1 text-sm">{t("settings.hold")}
                  <input name="hold_days" type="number" min={1} max={365} defaultValue={settings.hold_days} className={inputClass} /></label>
              </div>
              {/* Cash payout amounts (partners migration): typed in dollars, kept in cents. */}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-sm">{tp("settingsMin")}
                  <input name="min_payout" type="number" min={1} step="0.01" defaultValue={settings.min_payout_cents / 100} className={inputClass} /></label>
                <label className="flex flex-col gap-1 text-sm">{tp("settingsApproval")}
                  <input name="approval" type="number" min={1} step="0.01" defaultValue={settings.approval_cents / 100} className={inputClass} /></label>
                <label className="flex flex-col gap-1 text-sm">{tp("settingsFee")}
                  <input name="instant_fee" type="number" min={0} step="0.01" defaultValue={settings.instant_fee_cents / 100} className={inputClass} /></label>
              </div>
            </ReferralForm>
          </Panel>
        )}
      </div>
    </>
  );
}

// One live rule with its rates.
async function RuleCard({ rule, name }: { rule: RuleView; name: string | null }) {
  const t = await getTranslations("referrals.team.rules");
  const format = await getFormatter();
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const title = rule.scope === "client_default" ? t("clientDefault") : rule.scope === "partner_default" ? t("partnerDefault") : t("customFor", { name: name ?? "?" });
  const terms = [
    rule.duration === "months" ? t("months", { months: rule.months ?? 0 }) : t("firstPurchase"),
    rule.cap_cents ? t("cap", { amount: money(rule.cap_cents) }) : null,
    rule.credit_bonus_percent ? t("bonus", { percent: rule.credit_bonus_percent }) : null,
  ].filter(Boolean).join(" · ");
  return (
    <div className="rounded-2xl border border-hair p-4 text-sm">
      <p className="font-medium">{title}</p>
      <p className="mb-2 text-xs text-ink-3">{terms}</p>
      <ul className="flex flex-col gap-1">
        {rule.rates.map((r, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="text-ink-2">{r.offer_id === null ? t("other") : r.offer_name ?? "?"}</span>
            <span className="font-mono">{r.kind === "flat" ? money(r.flat_cents ?? 0) : `${(r.percent_bps ?? 0) / 100}%`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The change form starts from the client default's numbers.
function prefillFrom(rule: RuleView | undefined, offers: { id: string; name: string }[]): RulePrefill {
  const value = (r: RuleView["rates"][number]) =>
    ({ kind: r.kind, value: r.kind === "flat" ? String((r.flat_cents ?? 0) / 100) : String((r.percent_bps ?? 0) / 100) });
  const other = rule?.rates.find((r) => r.offer_id === null);
  const byOffer: RulePrefill["offers"] = {};
  for (const o of offers) {
    const r = rule?.rates.find((x) => x.offer_id === o.id);
    if (r) byOffer[o.id] = value(r);
  }
  return {
    duration: rule?.duration ?? "first_purchase", months: rule?.months ? String(rule.months) : "",
    cap: rule?.cap_cents ? String(rule.cap_cents / 100) : "", bonus: rule?.credit_bonus_percent ? String(rule.credit_bonus_percent) : "",
    other: other ? value(other) : { kind: "percent", value: "10" }, offers: byOffer,
  };
}
