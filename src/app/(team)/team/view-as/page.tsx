// /team/view-as: a superadmin starts "view as client" here (pick a company,
// give a reason), and lands back here when a session ends.
//
// Who may use it: holders of impersonate.view_as (superadmins), after
// two-factor. src/proxy.ts and guardPage keep everyone else out of /team; the
// database checks the right again when the session starts.
// While a session is live this page stays open (every other team page sends
// the superadmin to the client's home), so it can always end the session.
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getViewAs } from "@/lib/view-as/session";
import { endViewAs } from "@/lib/view-as/actions";
import { hasPassed } from "@/lib/view-as/cookie";
import { Notice } from "@/components/auth/form-bits";
import { StartForm } from "./start-form";

type SessionRow = {
  id: string;
  org_id: string;
  superadmin_name: string;
  reason: string;
  started_at: string;
  expires_at: string;
  ended_at: string | null;
};

export default async function ViewAsPage({ searchParams }: PageProps<"/team/view-as">) {
  await guardPage("/team/view-as");
  const t = await getTranslations("viewAs.page");
  const format = await getFormatter();
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const ended = (await searchParams).ended;

  const frame = (body: ReactNode) => (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-8 px-6 py-8">
      <nav aria-label={t("breadcrumb")} className="text-sm text-ink-3">
        <Link href="/team" className="hover:text-ink">{t("crumbTeam")}</Link>
        <span aria-hidden="true"> › </span>
        <span className="text-ink">{t("title")}</span>
      </nav>
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="mt-2 max-w-3xl text-ink-2">{t("intro")}</p>
      </header>
      {ended === "1" && <Notice>{t("endedNotice")}</Notice>}
      {ended === "expired" && <Notice>{t("expiredNotice")}</Notice>}
      {body}
    </main>
  );

  // A session is live: offer to go to the client's pages or end it.
  const live = await getViewAs();
  if (live) {
    return frame(
      <section className="flex flex-col gap-4 rounded-2xl border border-amber/40 bg-amber/10 p-6">
        <p className="font-medium">{t("liveTitle", { company: live.orgName })}</p>
        <p className="text-sm text-ink-2">{t("liveBody", { time: when(live.expiresAt) })}</p>
        <div className="flex flex-wrap gap-3">
          <Link href="/home" className="rounded-xl bg-blue px-4 py-2 font-medium text-white hover:opacity-90">
            {t("openPortal")}
          </Link>
          <form action={endViewAs}>
            <button type="submit" className="rounded-xl border border-hair bg-surface-2 px-4 py-2 font-medium hover:border-ink-3">
              {t("endNow")}
            </button>
          </form>
        </div>
      </section>,
    );
  }

  if (!(await can("impersonate.view_as"))) {
    return frame(<p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("notAllowed")}</p>);
  }

  // The companies to choose from, and the latest sessions (superadmins read
  // them through audit.view).
  const supabase = await createClient({ viewAs: false });
  const [orgs, sessions] = await Promise.all([
    supabase.from("organizations").select("id, name, status").order("name").limit(1000),
    supabase.from("impersonation_sessions")
      .select("id, org_id, superadmin_name, reason, started_at, expires_at, ended_at")
      .order("started_at", { ascending: false }).limit(10),
  ]);
  if (orgs.error || sessions.error) throw new Error("Could not load the view-as page");
  const companies = (orgs.data ?? []) as { id: string; name: string; status: string }[];
  const names = new Map(companies.map((o) => [o.id, o.name]));

  return frame(
    <>
      <StartForm companies={companies.map(({ id, name, status }) => ({ id, name, status }))} />

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-lg font-semibold">{t("recentTitle")}</h2>
        {sessions.data.length === 0 && <p className="text-sm text-ink-3">{t("recentNone")}</p>}
        <ul className="flex flex-col divide-y divide-hair rounded-2xl border border-hair bg-surface">
          {(sessions.data as SessionRow[]).map((s) => {
            const state = s.ended_at ? "ended" : hasPassed(s.expires_at) ? "expired" : "live";
            return (
              <li key={s.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-3 text-sm">
                <span className="font-mono text-xs text-ink-3">{when(s.started_at)}</span>
                <span className="font-medium">{names.get(s.org_id) ?? t("unknownCompany")}</span>
                <span className="text-ink-2">{s.superadmin_name}</span>
                <span className="min-w-0 flex-1 truncate text-ink-3">“{s.reason}”</span>
                <span className={state === "live" ? "text-amber" : "text-ink-3"}>{t(`state.${state}`)}</span>
              </li>
            );
          })}
        </ul>
      </section>
    </>,
  );
}
