// The amber bar across the top of every page while a superadmin views the
// portal as a client: whose view it is, who is viewing and why, that it is
// read only, how long is left, and an "End now" button.
// Drawn by the root layout (src/app/layout.tsx) so no page can forget it.
// It shows nothing (and asks the database nothing) when no view-as cookie is set.
import { getTranslations } from "next-intl/server";
import { getViewAs } from "@/lib/view-as/session";
import { endViewAs } from "@/lib/view-as/actions";
import { secondsLeft } from "@/lib/view-as/cookie";
import { Countdown, PageLogger } from "./banner-parts";

export async function ViewAsBanner() {
  const viewAs = await getViewAs();
  if (!viewAs) return null;
  const t = await getTranslations("viewAs.banner");
  const expiresAt = Date.parse(viewAs.expiresAt);

  return (
    <div role="region" aria-label={t("label")} data-testid="view-as-banner"
      className="relative z-50 border-b border-amber/40 bg-amber/10 px-4 py-2.5 text-sm sm:px-6 lg:px-10">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1">
          <span className="font-semibold text-amber">{t("viewing", { company: viewAs.orgName })}</span>
          <span className="text-ink-2">
            {" · "}{t("readOnly")}
            {" · "}{t("by", { name: viewAs.superadminName })}
            {" · "}{t("reason", { reason: viewAs.reason })}
            {" · "}<Countdown expiresAt={expiresAt} initialSeconds={secondsLeft(expiresAt)} />
            {" · "}{t("logged")}
          </span>
        </p>
        <form action={endViewAs}>
          <button type="submit"
            className="rounded-lg border border-amber/50 px-3 py-1.5 font-medium text-ink hover:bg-amber/15">
            {t("endNow")}
          </button>
        </form>
      </div>
      <PageLogger />
    </div>
  );
}
