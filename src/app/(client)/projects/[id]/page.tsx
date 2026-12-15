// One project (/projects/<id>): status and dates, the milestones in order,
// the team's updates and the project's files.
//
// A project of another company is shown exactly like one that does not
// exist ("not found"): the database hides it, so there is nothing to show.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getProject } from "@/lib/client/queries";
import { day } from "@/lib/client/format";
import { Card, FileList, MilestoneTimeline, StatusPill, UpdatesFeed } from "@/components/client/parts";
import { BackIcon } from "@/components/client/icons";

export default async function ProjectPage({ params }: PageProps<"/projects/[id]">) {
  const { id } = await params;
  await guardPage(`/projects/${id}`);
  const data = await getProject(id);
  if (!data) notFound();
  const { project, updates, files } = data;

  const t = await getTranslations("client.project");
  const format = await getFormatter();
  const done = project.milestones.filter((m) => m.status === "done").length;

  return (
    <>
      <Link href="/projects" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("back")}
      </Link>

      <header className="mt-4 mb-6 flex flex-wrap items-start gap-3 lg:mb-8">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
          <h1 className="mt-2 break-words font-display text-3xl font-semibold tracking-tight sm:text-4xl">{project.name}</h1>
          {project.summary && <p className="mt-2 max-w-3xl whitespace-pre-line text-ink-2">{project.summary}</p>}
        </div>
        <StatusPill status={project.status} />
      </header>

      {/* Key facts: start, target, steps done. */}
      <dl className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:mb-6">
        {[
          { label: t("start"), value: project.start_date ? day(format, project.start_date) : t("notSet") },
          { label: t("target"), value: project.due_date ? day(format, project.due_date) : t("notSet") },
          { label: t("steps"), value: t("stepsValue", { done, total: project.milestones.length }) },
        ].map((fact) => (
          <div key={fact.label} className="rounded-2xl border border-hair bg-surface px-4 py-3">
            <dt className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">{fact.label}</dt>
            <dd className="mt-1 font-display text-lg font-semibold">{fact.value}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-col gap-5 lg:gap-6">
        <Card title={t("milestones")}>
          <MilestoneTimeline milestones={project.milestones} />
        </Card>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-6">
          <Card title={t("updates")}>
            <UpdatesFeed updates={updates} />
          </Card>
          <Card title={t("files")}>
            <FileList files={files} />
          </Card>
        </div>
      </div>
    </>
  );
}
