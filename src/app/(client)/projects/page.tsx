// Projects (/projects): every project of the client's company, newest first,
// with its status, dates and how many steps are done.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getCurrentOrg, listProjects } from "@/lib/client/queries";
import { day } from "@/lib/client/format";
import { Card, StatusPill, StepProgress } from "@/components/client/parts";
import { ArrowIcon } from "@/components/client/icons";

export default async function ProjectsPage() {
  await guardPage("/projects");
  const t = await getTranslations("client.projects");
  const format = await getFormatter();
  const org = await getCurrentOrg();
  const projects = org ? await listProjects(org.id) : [];

  return (
    <>
      <header className="mb-6 lg:mb-8">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        {org && <p className="mt-2 text-ink-2">{t("subtitle")}</p>}
      </header>

      {projects.length === 0 ? (
        <Card><p className="text-ink-2">{org ? t("empty") : t("noOrg")}</p></Card>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 lg:gap-5">
          {projects.map((p) => (
            <li key={p.id}>
              <Link href={`/projects/${p.id}`}
                className="flex h-full flex-col gap-4 rounded-3xl border border-hair bg-surface p-5 transition-colors hover:border-ink-3 sm:p-6">
                <span className="flex items-start gap-3">
                  <span className="min-w-0 flex-1 font-display text-lg font-semibold tracking-tight">{p.name}</span>
                  <StatusPill status={p.status} />
                </span>
                {p.summary && <span className="line-clamp-2 text-sm text-ink-2">{p.summary}</span>}
                <StepProgress milestones={p.milestones} />
                <span className="mt-auto flex items-center gap-4 text-sm text-ink-3">
                  {p.start_date && <span>{t("started", { date: day(format, p.start_date) })}</span>}
                  {p.due_date && <span>{t("target", { date: day(format, p.due_date) })}</span>}
                  <span aria-hidden="true" className="ml-auto text-blue"><ArrowIcon /></span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
