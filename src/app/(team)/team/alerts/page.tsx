// /team/alerts: the signed-in team member's alerts (the bell in the top bar
// opens it), newest first, with "Open" and "Mark as read".
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listMyAlerts } from "@/lib/alerts/queries";
import { PageHeader } from "@/components/team/parts";
import { AlertList } from "@/components/alerts/alert-list";

export default async function TeamAlertsPage({ searchParams }: PageProps<"/team/alerts">) {
  await guardPage("/team/alerts");
  const t = await getTranslations("alerts.page");
  const failed = (await searchParams).error === "mark";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("subtitle")} />
      <AlertList area="team" alerts={await listMyAlerts()} failed={failed} />
    </div>
  );
}
