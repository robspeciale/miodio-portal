// /team/alerts: every notification of the signed-in team member, with
// filters, sorting and search ("View all" in the bell's dropdown opens it).
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { countUnreadAlerts, listMyAlerts } from "@/lib/alerts/queries";
import { PAGE_SIZE, readFilters } from "@/lib/alerts/list";
import { PageHeader } from "@/components/team/parts";
import { AlertCenter } from "@/components/alerts/alert-center";

export default async function TeamAlertsPage({ searchParams }: PageProps<"/team/alerts">) {
  await guardPage("/team/alerts");
  const t = await getTranslations("alerts.page");
  const filters = readFilters(await searchParams);
  const [first, unread] = await Promise.all([listMyAlerts(filters, PAGE_SIZE), countUnreadAlerts()]);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <PageHeader title={t("title")} summary={t("subtitle")} />
      <AlertCenter filters={filters} first={first} unread={unread} now={new Date().toISOString()} />
    </div>
  );
}
