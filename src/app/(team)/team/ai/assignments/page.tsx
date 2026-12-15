// /team/ai/assignments: the default and backup model for each AI job, and
// whether the job keeps its own model when the saver takes over near the
// cap. An empty model means the fallback set on the Spending page.
// Needs llm.manage.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, getSettings, listAssignments, listModels } from "@/lib/ai/queries";
import { readAiNotices } from "@/lib/ai/notices";
import { saveAssignmentAction } from "@/lib/ai/actions";
import { AI_JOBS } from "@/lib/ai/jobs";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { Panel, buttonSecondary, input } from "@/components/team/parts";

export default async function AssignmentsPage({ searchParams }: PageProps<"/team/ai/assignments">) {
  await guardPage("/team/ai/assignments");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("ai.assignments");
  const [assignments, models, settings] = await Promise.all([listAssignments(), listModels(), getSettings()]);
  const name = (id: string | null | undefined) => models.find((m) => m.id === id)?.name ?? "";
  // Computers (xl): one row per job, like a spreadsheet. Smaller screens:
  // each job becomes a small card, with a caption over each box.
  const wide = "xl:grid-cols-[minmax(12rem,1.3fr)_minmax(10rem,1fr)_minmax(10rem,1fr)_10rem_auto]";
  const grid = `grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:items-center ${wide}`;
  // The caption over a box; hidden on computers, where the header row names the columns.
  const cap = "text-xs text-ink-3 xl:hidden";

  return (
    <AiFrame tab="assignments" manage notices={readAiNotices(await searchParams)}>
      <Panel>
        <div className={`hidden ${wide} items-center gap-3 border-b border-hair pb-3 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3 xl:grid`}>
          <span>{t("job")}</span>
          <span>{t("model")}</span>
          <span>{t("backup")}</span>
          <span>{t("keepOwn")}</span>
          <span />
        </div>
        <ul className="divide-y divide-hair">
          {AI_JOBS.map((job) => {
            const a = assignments.find((x) => x.job === job);
            if (!a) return null;
            const fallback = t("fallback", { name: name(settings?.default_model_id) });
            const fallbackBackup = t("fallback", { name: name(settings?.backup_model_id) || t("none") });
            return (
              <li key={job}>
                <form action={saveAssignmentAction} className={`${grid} py-3`}>
                  <input type="hidden" name="job" value={job} />
                  <span className="min-w-0 sm:col-span-2 xl:col-span-1">
                    <span className="block font-medium">{t(`jobs.${job}`)}</span>
                    <span className="block text-xs text-ink-3">{t(`hints.${job}`)}</span>
                  </span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span aria-hidden="true" className={cap}>{t("model")}</span>
                    <select name="model" defaultValue={a.model_id ?? ""} aria-label={t("modelLabel", { job: t(`jobs.${job}`) })} className={input}>
                    <option value="">{fallback}</option>
                    {models.map((m) => <option key={m.id} value={m.id} disabled={!m.active}>{m.name}</option>)}
                  </select>
                  </span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span aria-hidden="true" className={cap}>{t("backup")}</span>
                    <select name="backup" defaultValue={a.backup_model_id ?? ""} aria-label={t("backupLabel", { job: t(`jobs.${job}`) })} className={input}>
                    <option value="">{fallbackBackup}</option>
                    {models.map((m) => <option key={m.id} value={m.id} disabled={!m.active}>{m.name}</option>)}
                  </select>
                  </span>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="keepOwn" defaultChecked={a.keep_own_on_saver} className="size-4" />
                    {t("keepOwnShort")}
                  </label>
                  <button type="submit" className={`${buttonSecondary} sm:justify-self-start xl:justify-self-auto`}>{t("save")}</button>
                </form>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 text-xs text-ink-3">{t("note")}</p>
      </Panel>
    </AiFrame>
  );
}
