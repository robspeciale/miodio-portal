// Affiliates > Partners (/team/affiliates/partners): partner applications
// and the list of partners (plan "Affiliates"; Build spec flow 8).
//
//   * applications waiting: name, brand, website, how they will promote,
//     where they applied (portal or website). Approve, or decline with a
//     reason the applicant sees. Approving makes the partner (on cash, with
//     a code from their brand) and emails them a welcome.
//   * recently decided applications
//   * partners: pause, remove or activate (a paused partner earns nothing
//     new and gets no payouts until active again)
// Needs affiliates.manage (admins, superadmins); the database functions
// check it again. What partners brought in is on the first tab.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listApplications, listPartners } from "@/lib/payouts/queries";
import { partnerStatusAction, reviewApplicationAction } from "@/lib/payouts/actions";
import { PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { PartnerForm } from "@/components/partners/action-form";
import { AffiliateTabs } from "@/components/partners/team-tabs";

export default async function PartnersPage() {
  await guardPage("/team/affiliates/partners");
  const tr = await getTranslations("referrals.team");
  const t = await getTranslations("partners.team");
  const ts = await getTranslations("partners.status");
  const format = await getFormatter();
  const header = <PageHeader eyebrow={tr("eyebrow")} title={tr("title")} />;
  if (!(await can("affiliates.manage"))) return <>{header}<AffiliateTabs current="partners" /><Panel><p className="text-ink-2">{tr("noAccess")}</p></Panel></>;

  const [apps, partners] = await Promise.all([listApplications(), listPartners()]);
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const waiting = apps.filter((a) => a.status === "in_review");
  const decided = apps.filter((a) => a.status !== "in_review").slice(0, 10);

  return (
    <>
      {header}
      <AffiliateTabs current="partners" />
      <div className="flex flex-col gap-6">
        <Panel title={t("partnersTitle")}>
          {waiting.length === 0 ? <p className="text-ink-2">{t("partnersEmpty")}</p> : (
            <ul className="divide-y divide-hair">
              {waiting.map((a) => (
                <li key={a.id} className="flex flex-col gap-3 py-4">
                  <div className="text-sm">
                    <p className="font-medium">{a.name}{a.brand_name ? ` · ${a.brand_name}` : ""}</p>
                    <p className="text-ink-2">{a.email}{a.website ? ` · ${a.website}` : ""}</p>
                    {a.promotion && <p className="mt-1 whitespace-pre-line text-ink-2">{a.promotion}</p>}
                    <p className="mt-1 text-xs text-ink-3">{t("applied", { date: date(a.created_at), source: t(`sources.${a.source}`) })}</p>
                  </div>
                  <div className="flex flex-wrap items-start gap-3">
                    <PartnerForm action={reviewApplicationAction} submitLabel={t("approve")} variant="primary">
                      <input type="hidden" name="app" value={a.id} />
                      <input type="hidden" name="decision" value="approve" />
                    </PartnerForm>
                    <PartnerForm action={reviewApplicationAction} submitLabel={t("decline")} variant="danger" className="sm:flex-row sm:items-start">
                      <input type="hidden" name="app" value={a.id} />
                      <input type="hidden" name="decision" value="decline" />
                      <input name="reason" required maxLength={300} placeholder={t("reason")} aria-label={t("reason")} className={`${inputClass} sm:w-72`} />
                    </PartnerForm>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t("listTitle")}>
          {partners.length === 0 ? <p className="text-ink-2">{t("listEmpty")}</p> : (
            <ul className="divide-y divide-hair">
              {partners.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{p.brand_name ?? "?"}</span>
                    <span className="block text-xs text-ink-3">
                      {date(p.created_at)} · {tr(`people.forms.${p.reward_form as "credit"}`)}{p.user_id ? "" : ` · ${t("waitingAccount")}`}
                    </span>
                  </span>
                  <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{tr(`people.statuses.${p.status as "paused"}`)}</span>
                  {(["active", "paused", "removed"] as const).filter((s) => s !== p.status).map((s) => (
                    <PartnerForm key={s} action={partnerStatusAction} submitLabel={t(s === "active" ? "activate" : s === "paused" ? "pause" : "remove")}
                      variant={s === "removed" ? "danger" : "outline"}>
                      <input type="hidden" name="referrer" value={p.id} />
                      <input type="hidden" name="status" value={s} />
                    </PartnerForm>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {decided.length > 0 && (
          <Panel title={t("recentTitle")}>
            <ul className="divide-y divide-hair">
              {decided.map((a) => (
                <li key={a.id} className="py-3 text-sm">
                  <span className="flex items-center gap-3">
                    <span className="min-w-0 flex-1">{a.name} · {a.email}</span>
                    <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{ts(a.status)}</span>
                  </span>
                  {a.decline_reason && <span className="mt-1 block text-xs text-ink-3">{a.decline_reason}</span>}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </>
  );
}
