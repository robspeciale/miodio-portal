// Your referrals (/partner/referrals): everyone a partner referred, in one
// table they can search, sort and filter by status and by reward.
//
// It shows no more about a person than the partner dashboard does: first
// name, city, the date, the status, what they bought and the partner's own
// reward. The database decides that (public.partner_my_referrals), so a
// contact detail never reaches this page. Paused and removed partners still
// see their list; someone who is not a partner goes to /partner to apply.
import Link from "next/link";
import { redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { portalUrl } from "@/lib/email/templates/layout";
import { SITE_URL } from "@/lib/referrals/code";
import { getPartnerProgram, listPartnerReferrals } from "@/lib/payouts/queries";
import { PageHeader, Panel, outlineButton } from "@/components/billing/parts";
import { NeverReuse } from "@/components/referrals/never-reuse";
import { CodePicker } from "@/components/referrals/code-picker";
import { DataTable } from "@/components/team/data-table";

// The states a reward can be in, with the amount each one reads.
const REWARDS = [["onHold", "on_hold_cents"], ["payable", "payable_cents"], ["paid", "paid_cents"]] as const;
const STATUSES = ["registered", "review", "joined", "client", "ended"] as const;

export default async function PartnerReferralsPage() {
  await guardPage("/partner/referrals");
  const program = await getPartnerProgram();
  if (!program) redirect("/partner");
  const [t, d, format, referrals] = await Promise.all([
    getTranslations("partners.referrals"), getTranslations("partners"), getFormatter(), listPartnerReferrals(),
  ]);
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const code = program.code ?? "";
  // The link and the code belong to partners who can refer now.
  const open = program.status === "active" && program.accepted && program.running;

  return (
    <>
      <PageHeader eyebrow={d("dashboard.eyebrow")} title={t("title")}
        actions={<Link href="/partner" className={outlineButton}>{t("back")}</Link>} />
      <div className="flex flex-col gap-6">
        {open && (
          <Panel title={d("dashboard.linkTitle")}>
            <p className="break-all font-mono text-sm">{`${SITE_URL}/?ref=${code}`}</p>
            <CodePicker code={code} org={null} links={[`${SITE_URL}/?ref=`, portalUrl("/r/")]} />
          </Panel>
        )}
        <NeverReuse orgId={null} panel />
        <Panel>
          <p className="mb-4 text-xs text-ink-3">{d("dashboard.referralsPrivacy")}</p>
          {referrals.length === 0 ? <p className="text-ink-2">{d("dashboard.referralsEmpty")}</p> : (
            <DataTable stack caption={t("title")} searchFrom={0} testId="partner-referrals"
              initialSort={{ col: 1, dir: "desc" }}
              columns={[
                { label: t("person") }, { label: t("date"), cellClass: "py-3 whitespace-nowrap" }, { label: t("status") },
                { label: t("bought") }, { label: t("reward"), align: "right", cellClass: "py-3 whitespace-nowrap" },
              ]}
              filters={[
                { label: t("filterStatus"), all: t("all"), options: STATUSES.map((s) => ({ value: s, label: d(`status.${s}`) })) },
                { label: t("filterReward"), all: t("all"), options: [...REWARDS.map(([k]) => k), "none" as const].map((k) => ({ value: k, label: t(`rewardState.${k}`) })) },
              ]}
              rows={referrals.map((r) => {
                const name = r.first_name ?? d("dashboard.someone");
                const city = r.city ?? d("dashboard.noCity");
                const date = format.dateTime(new Date(r.joined_at), { month: "short", day: "numeric", year: "numeric" });
                const rewards = REWARDS.filter(([, cents]) => r[cents] > 0);
                const total = rewards.reduce((sum, [, cents]) => sum + r[cents], 0);
                // Custom work has no name in the catalog; a reward still proves a purchase.
                const bought = r.bought.length ? r.bought.join(", ") : d(total > 0 ? "dashboard.boughtOther" : "dashboard.boughtNothing");
                return {
                  key: r.id,
                  cells: [
                    <span key="p"><span className="block font-medium">{name}</span><span className="block text-xs text-ink-3">{city}</span></span>,
                    date,
                    <span key="s" className="whitespace-nowrap rounded-full border border-hair px-2.5 py-0.5 text-xs">{d(`status.${r.status}`)}</span>,
                    bought,
                    rewards.length === 0 ? <span key="r" className="text-ink-3">{t("rewardState.none")}</span> : (
                      <span key="r">{rewards.map(([k, cents]) => <span key={k} className="block">{d(`dashboard.${k}`, { amount: usd(r[cents]) })}</span>)}</span>
                    ),
                  ],
                  sort: [name, Date.parse(r.joined_at), d(`status.${r.status}`), bought, total],
                  text: `${name} ${city} ${date} ${d(`status.${r.status}`)} ${bought}`,
                  tags: [[r.status], rewards.length ? rewards.map(([k]) => k) : ["none"]],
                };
              })} />
          )}
        </Panel>
      </div>
    </>
  );
}
