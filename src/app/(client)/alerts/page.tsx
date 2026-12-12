// /alerts: the signed-in client's alerts (the bell in the top bar opens it),
// newest first, with "Open" and "Mark as read". Alerts are personal: while a
// superadmin views the portal as a client, this page shows a note instead.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listMyAlerts } from "@/lib/alerts/queries";
import { AlertList } from "@/components/alerts/alert-list";

export default async function AlertsPage({ searchParams }: PageProps<"/alerts">) {
  const { state } = await guardPage("/alerts");
  const t = await getTranslations("alerts.page");
  const failed = (await searchParams).error === "mark";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header>
        <p className="font-mono text-xs uppercase tracking-widest text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("subtitle")}</p>
      </header>
      {state.viewingAs
        ? <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("viewingAs")}</p>
        : <AlertList area="client" alerts={await listMyAlerts()} failed={failed} />}
    </div>
  );
}
