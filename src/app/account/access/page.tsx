// /account/access: for a client's Owner, who on the team opened the
// company's saved logins (and why), and every time the team viewed the
// portal as the company (who, when, how long, why). Nothing here can be
// changed or deleted, by the client or by the team.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { homeFor } from "@/lib/auth/route-for";
import { getCurrentOrg } from "@/lib/client/queries";
import { getAccessHistory } from "@/lib/access/queries";
import { AuthShell } from "@/components/auth/auth-shell";
import { hasPassed } from "@/lib/view-as/cookie";

export default async function AccessPage() {
  const { state } = await guardPage("/account/access");
  const t = await getTranslations("viewAs.access");
  const c = await getTranslations("auth.common");
  const v = await getTranslations("viewAs");
  const format = await getFormatter();
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const back = <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>;

  // Viewing as a client: hidden, like the other security pages.
  if (state.viewingAs) {
    return <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={v("hidden")} wide>{back}</AuthShell>;
  }

  // Only a company's Owner (vault.view_log on the client side) sees this.
  const org = await getCurrentOrg();
  if (!org || state.staffRole || !(await can("vault.view_log", org.id))) {
    return <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("ownerOnly")} wide>{back}</AuthShell>;
  }

  const { vault, sessions } = await getAccessHistory(org.id);

  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle", { company: org.name })} wide>
      <div className="flex flex-col gap-8">
        <section className="flex flex-col gap-3" aria-labelledby="access-views">
          <h2 id="access-views" className="font-display text-lg font-semibold">{t("viewsTitle")}</h2>
          <p className="text-sm text-ink-2">{t("viewsBody")}</p>
          {sessions.length === 0 && <p className="text-sm text-ink-3">{t("viewsNone")}</p>}
          <ul className="flex flex-col gap-2" data-testid="access-sessions">
            {sessions.map((s) => {
              const end = s.ended_at ?? (hasPassed(s.expires_at) ? s.expires_at : null);
              return (
                <li key={s.id} className="rounded-xl border border-hair bg-surface-2 px-4 py-3 text-sm">
                  <p className="font-medium">{t("viewLine", { name: s.superadmin_name, time: when(s.started_at) })}</p>
                  <p className="mt-1 text-ink-2">{t("reason", { reason: s.reason })}</p>
                  <p className="mt-1 text-xs text-ink-3">
                    {end ? t("viewEnded", { time: when(end) }) : t("viewLive")}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="flex flex-col gap-3" aria-labelledby="access-vault">
          <h2 id="access-vault" className="font-display text-lg font-semibold">{t("vaultTitle")}</h2>
          <p className="text-sm text-ink-2">{t("vaultBody")}</p>
          {vault.length === 0 && <p className="text-sm text-ink-3">{t("vaultNone")}</p>}
          <ul className="flex flex-col gap-2">
            {vault.map((e) => (
              <li key={e.id} className="rounded-xl border border-hair bg-surface-2 px-4 py-3 text-sm">
                <p className="font-medium">
                  {t(`vaultAction.${e.action}`, {
                    name: e.actor_name ?? t("someone"),
                    who: e.actor_is_staff ? "team" : "client",
                    login: e.system_name,
                  })}
                </p>
                {e.reason && <p className="mt-1 text-ink-2">{t("reason", { reason: e.reason })}</p>}
                <p className="mt-1 text-xs text-ink-3">{when(e.at)}</p>
              </li>
            ))}
          </ul>
        </section>

        {back}
      </div>
    </AuthShell>
  );
}
