// Building blocks shared by the client home and the project pages:
// cards, status pills, the milestone timeline, the updates feed and file lists.
// They only draw what they are given; the pages fetch the data.
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import type { FileRow, Milestone, MilestoneStatus, ProjectStatus, ProjectUpdate } from "@/lib/client/queries";
import { day, fileSize, shortDate } from "@/lib/client/format";
import { ArrowIcon, FileIcon } from "./icons";

// A rounded panel with a title row (title, optional pill, optional link on the right).
export function Card({ title, pill, action, children, className = "" }: {
  title?: ReactNode;
  pill?: ReactNode;
  action?: { href: string; label: string };
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-3xl border border-hair bg-surface p-5 sm:p-7 ${className}`}>
      {(title || action) && (
        <div className="mb-5 flex items-center gap-3">
          {title && <h2 className="font-display text-lg font-semibold tracking-tight sm:text-xl">{title}</h2>}
          {pill}
          {action && <MoreLink href={action.href}>{action.label}</MoreLink>}
        </div>
      )}
      {children}
    </section>
  );
}

// The blue "Open ->" style link at the right of a card's title row.
export function MoreLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-blue hover:underline">
      {children}
      <ArrowIcon />
    </Link>
  );
}

// Colors for each status. Amber means "waiting on you"; blue means work is
// moving. (Mint is kept for approvals only, so it is not used here.)
const TONE: Record<ProjectStatus | MilestoneStatus, string> = {
  planning: "border-hair text-ink-2",
  upcoming: "border-hair text-ink-3",
  in_progress: "border-blue/30 bg-blue/10 text-blue",
  waiting_on_client: "border-amber/30 bg-amber/10 text-amber",
  live: "border-ice/30 bg-ice/10 text-ice",
  done: "border-hair text-ink-3",
};

// A small pill with a dot: "In progress", "Waiting on you", "Live"...
export async function StatusPill({ status }: { status: ProjectStatus | MilestoneStatus }) {
  const t = await getTranslations("client.status");
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE[status]}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(status)}
    </span>
  );
}

// A small amber pill with a count, like "2 open".
export function CountPill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber/10 px-2.5 py-0.5 text-xs font-medium text-amber">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

// The line under a milestone's title: when it was done, or when it is due.
async function milestoneNote(m: Milestone) {
  const t = await getTranslations("client.milestone");
  const format = await getFormatter();
  if (m.status === "done" && m.completed_at) return t("doneOn", { date: shortDate(format, m.completed_at) });
  if (m.status === "waiting_on_client") return t("waitingOnYou");
  if (m.due_date) return t("due", { date: day(format, m.due_date) });
  return t("noDate");
}

// The dot for each milestone: filled when done, a blue ring when in progress,
// amber when it waits on the client, hollow when still to come.
function Dot({ status }: { status: MilestoneStatus }) {
  const look = {
    done: "border-blue bg-blue",
    in_progress: "border-blue bg-bg ring-4 ring-blue/20",
    waiting_on_client: "border-amber bg-bg ring-4 ring-amber/20",
    upcoming: "border-ink-3 bg-bg",
  }[status];
  return <span aria-hidden="true" className={`relative z-10 size-4 shrink-0 rounded-full border-2 ${look}`} />;
}

// The project's steps in order. Across the card on wider screens (as on the
// mockup), and down the screen on phones, where there is no room across.
export async function MilestoneTimeline({ milestones }: { milestones: Milestone[] }) {
  const t = await getTranslations("client.milestone");
  if (milestones.length === 0) return <p className="text-sm text-ink-3">{t("none")}</p>;
  const notes = await Promise.all(milestones.map(milestoneNote));
  const status = await getTranslations("client.status");

  return (
    <ol className="flex flex-col sm:flex-row">
      {milestones.map((m, i) => {
        const last = i === milestones.length - 1;
        return (
          <li key={m.id} className="flex gap-4 sm:min-w-0 sm:flex-1 sm:flex-col sm:gap-3">
            {/* The dot and the line leading to the next step (blue once this step is done). */}
            <div className="flex flex-col items-center sm:flex-row">
              <Dot status={m.status} />
              {!last && (
                <span aria-hidden="true"
                  className={`my-1 w-0.5 flex-1 sm:mx-1 sm:my-0 sm:h-0.5 sm:w-auto ${m.status === "done" ? "bg-blue" : "bg-hair"}`} />
              )}
            </div>
            <div className={`min-w-0 sm:pr-3 ${last ? "" : "pb-5 sm:pb-0"}`}>
              <p className="font-medium leading-tight">
                {m.title}
                <span className="sr-only"> ({status(m.status)})</span>
              </p>
              <p className={`mt-1 text-sm ${m.status === "waiting_on_client" ? "text-amber" : "text-ink-3"}`}>{notes[i]}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// "3 of 5 steps done", with one small bar per step underneath.
export async function StepProgress({ milestones }: { milestones: Milestone[] }) {
  const t = await getTranslations("client.milestone");
  if (milestones.length === 0) return null;
  const done = milestones.filter((m) => m.status === "done").length;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-ink-2">{t("progress", { done, total: milestones.length })}</p>
      <div aria-hidden="true" className="flex gap-1">
        {milestones.map((m) => (
          <span key={m.id} className={`h-1.5 flex-1 rounded-full ${
            m.status === "done" ? "bg-blue" : m.status === "waiting_on_client" ? "bg-amber" : m.status === "in_progress" ? "bg-blue/40" : "bg-surface-2"
          }`} />
        ))}
      </div>
    </div>
  );
}

// Project updates, newest first. They are always posted by the team.
export async function UpdatesFeed({ updates, projectNames }: {
  updates: ProjectUpdate[];
  projectNames?: Map<string, string>; // shown on the home page, where updates mix projects
}) {
  const t = await getTranslations("client.updates");
  const format = await getFormatter();
  if (updates.length === 0) return <p className="text-sm text-ink-3">{t("none")}</p>;
  return (
    <ul className="flex flex-col divide-y divide-hair">
      {updates.map((u) => (
        <li key={u.id} className="flex flex-col gap-1 py-4 first:pt-0 last:pb-0">
          <p className="font-mono text-[11px] uppercase tracking-widest text-ink-3">
            {projectNames?.get(u.project_id)
              ? t("metaWithProject", { date: shortDate(format, u.created_at), project: projectNames.get(u.project_id)! })
              : t("meta", { date: shortDate(format, u.created_at) })}
          </p>
          <p className="whitespace-pre-line text-[15px] leading-relaxed">{u.body}</p>
        </li>
      ))}
    </ul>
  );
}

// Files as a list: name, size and the day it was added.
export async function FileList({ files }: { files: FileRow[] }) {
  const t = await getTranslations("client.files");
  const format = await getFormatter();
  if (files.length === 0) return <p className="text-sm text-ink-3">{t("none")}</p>;
  return (
    <ul className="flex flex-col divide-y divide-hair">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl border border-hair bg-surface-2 text-ink-2">
            <FileIcon />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px]">{f.name}</span>
            <span className="block text-sm text-ink-3">
              {t("meta", { size: fileSize(format, f.size_bytes), date: shortDate(format, f.created_at) })}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
