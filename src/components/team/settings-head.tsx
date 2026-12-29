// The top of the Settings page: its title and its tabs.
//   Sign-in and security  /account/security      everyone on the team
//   Audit log             /team/audit            audit.view
//   Data retention        /team/data-retention   retention.manage or data.export
// Each tab is a page of its own, so old links to them keep working. A person
// with only the first tab sees no tabs at all.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { can } from "@/lib/auth/permissions";

export async function SettingsHead({ current }: { current: "security" | "audit" | "retention" }) {
  const t = await getTranslations("team.settingsTabs");
  const [audit, retention, exportRight] = await Promise.all([can("audit.view"), can("retention.manage"), can("data.export")]);
  const tabs = [
    { key: "security", href: "/account/security", show: true },
    { key: "audit", href: "/team/audit", show: audit },
    { key: "retention", href: "/team/data-retention", show: retention || exportRight },
  ].filter((tab) => tab.show);

  return (
    <header className="mb-6">
      <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("title")}</h1>
      {tabs.length > 1 && (
        // On a narrow phone the tabs scroll sideways instead of wrapping.
        <nav aria-label={t("label")} className="mt-4 flex gap-1 overflow-x-auto border-b border-hair [scrollbar-width:none]">
          {tabs.map((tab) => (
            <Link key={tab.key} href={tab.href} aria-current={tab.key === current ? "page" : undefined}
              className={`border-b-2 px-3 py-2.5 text-sm whitespace-nowrap ${
                tab.key === current ? "border-blue font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {t(tab.key)}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}
