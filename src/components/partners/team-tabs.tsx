// The four tabs at the top of the team's Affiliates screens:
//   Referrals and rewards  /team/affiliates           (stage 2 page)
//   Partners               /team/affiliates/partners  (applications, partners)
//   Payouts                /team/affiliates/payouts   (runs, approvals, reports)
//   Program                /team/affiliates/program   (terms, closings, ending)
// The team side menu keeps one "Affiliates" item: it highlights for every
// page under /team/affiliates, so the tabs are the way between the four.
import Link from "next/link";
import { getTranslations } from "next-intl/server";

const TABS = [
  { key: "overview", href: "/team/affiliates" },
  { key: "partners", href: "/team/affiliates/partners" },
  { key: "payouts", href: "/team/affiliates/payouts" },
  { key: "program", href: "/team/affiliates/program" },
] as const;

export async function AffiliateTabs({ current }: { current: (typeof TABS)[number]["key"] }) {
  const t = await getTranslations("partners.teamTabs");
  return (
    <nav aria-label={t("label")} className="mb-6 flex flex-wrap gap-2">
      {TABS.map((tab) => (
        <Link key={tab.key} href={tab.href} aria-current={tab.key === current ? "page" : undefined}
          className={`inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-medium ${
            tab.key === current ? "border-blue bg-blue/10 text-ink" : "border-hair bg-surface text-ink-2 hover:border-ink-3"}`}>
          {t(tab.key)}
        </Link>
      ))}
    </nav>
  );
}
