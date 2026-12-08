// Shown inside the client frame while a page's data loads: grey blocks in
// the shape of the page (a skeleton), never a spinner (plan: speed budget).
import { getTranslations } from "next-intl/server";

export default async function Loading() {
  const t = await getTranslations("client.shell");
  return (
    <div aria-busy="true" className="animate-pulse">
      <span className="sr-only">{t("loading")}</span>
      <div className="h-3 w-40 rounded-full bg-surface-2" />
      <div className="mt-4 h-8 w-72 max-w-full rounded-xl bg-surface-2" />
      <div className="mt-3 h-4 w-96 max-w-full rounded-full bg-surface-2" />
      <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex flex-col gap-5">
          <div className="h-48 rounded-3xl border border-hair bg-surface" />
          <div className="h-72 rounded-3xl border border-hair bg-surface" />
        </div>
        <div className="flex flex-col gap-5">
          <div className="h-40 rounded-3xl border border-hair bg-surface" />
          <div className="h-56 rounded-3xl border border-hair bg-surface" />
        </div>
      </div>
    </div>
  );
}
