// /alerts: every notification of the signed-in client, with filters, sorting
// and search ("View all" in the bell's dropdown opens it). Notifications are
// personal: while a superadmin views the portal as a client, this page shows
// a note instead.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { countUnreadAlerts, listMyAlerts } from "@/lib/alerts/queries";
import { PAGE_SIZE, readFilters } from "@/lib/alerts/list";
import { AlertCenter } from "@/components/alerts/alert-center";

export default async function AlertsPage({ searchParams }: PageProps<"/alerts">) {
  const { state } = await guardPage("/alerts");
  const t = await getTranslations("alerts.page");
  const filters = readFilters(await searchParams);
  const [first, unread] = state.viewingAs ? [null, 0] : await Promise.all([listMyAlerts(filters, PAGE_SIZE), countUnreadAlerts()]);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <header>
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("subtitle")}</p>
      </header>
      {state.viewingAs
        ? <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("viewingAs")}</p>
        : <AlertCenter filters={filters} first={first} unread={unread} now={new Date().toISOString()} />}
    </div>
  );
}
