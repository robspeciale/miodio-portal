// Pipeline columns (/team/pipeline/stages): rename a column, mark it as an
// open, won or lost column, move it left or right, delete an empty one, or
// add a new one at the end. Needs settings.manage (admins and superadmins);
// the database checks it again on every change.
// Two columns are used by the portal itself (where new leads start, and where
// a booked Strategy Session moves a deal): they can be renamed and moved but
// not deleted or closed. A column that holds deals cannot be deleted.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getStageSettings } from "@/lib/pipeline/queries";
import { addStage, deleteStage, moveStage, saveStage } from "@/lib/pipeline/actions";
import { readPipelineNotices } from "@/lib/pipeline/notices";
import { Empty, Field, PageHeader, Panel, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { PipelineNotices } from "@/components/pipeline/notices";
import { BackIcon } from "@/components/client/icons";

// The columns server code moves deals into by key (see the migration
// 20261213100000_pipeline_board.sql, which enforces the same rule).
const PROTECTED = ["new_lead", "session_booked"];

export default async function PipelineStagesPage({ searchParams }: PageProps<"/team/pipeline/stages">) {
  await guardPage("/team/pipeline/stages");
  const notices = readPipelineNotices(await searchParams);
  const t = await getTranslations("pipeline");

  const back = (
    <Link href="/team/pipeline" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
      <BackIcon />
      {t("stages.back")}
    </Link>
  );
  if (!(await can("settings.manage"))) {
    return (
      <>
        {back}
        <div className="mt-4"><PageHeader eyebrow={t("eyebrow")} title={t("stages.title")} /></div>
        <Panel><Empty>{t("stages.noAccess")}</Empty></Panel>
      </>
    );
  }
  const stages = await getStageSettings();
  const outcomes = ["open", "won", "lost"] as const;

  return (
    <>
      {back}
      <div className="mt-4">
        <PageHeader eyebrow={t("eyebrow")} title={t("stages.title")} summary={t("stages.summary")} />
      </div>
      <PipelineNotices {...notices} />

      <Panel>
        <ol className="flex flex-col divide-y divide-hair">
          {stages.map((s, i) => {
            const locked = PROTECTED.includes(s.key);
            return (
              <li key={s.id} className="flex flex-wrap items-end gap-3 py-3 first:pt-0 last:pb-0">
                <form action={saveStage} className="flex flex-1 flex-wrap items-end gap-3">
                  <input type="hidden" name="stage" value={s.id} />
                  <Field label={t("stages.name")} className="min-w-48 flex-1">
                    <input name="name" required maxLength={60} defaultValue={s.name} className={input} />
                  </Field>
                  <Field label={t("stages.kind")}>
                    <select name="outcome" defaultValue={s.outcome} className={input} disabled={locked}>
                      {outcomes.map((o) => <option key={o} value={o}>{t(`stages.outcomes.${o}`)}</option>)}
                    </select>
                  </Field>
                  {/* A disabled select sends nothing, so the locked column's outcome goes as a hidden field. */}
                  {locked && <input type="hidden" name="outcome" value={s.outcome} />}
                  <button type="submit" className={buttonSecondary}>{t("stages.save")}</button>
                </form>
                <span className="pb-2 font-mono text-xs text-ink-3">{t("stages.deals", { count: s.deals })}</span>
                <div className="flex gap-1">
                  {(["left", "right"] as const).map((direction) => (
                    <form key={direction} action={moveStage}>
                      <input type="hidden" name="stage" value={s.id} />
                      <input type="hidden" name="direction" value={direction} />
                      <button type="submit" className={buttonSecondary}
                        disabled={direction === "left" ? i === 0 : i === stages.length - 1}
                        aria-label={t(`stages.${direction}Label`, { name: s.name })}>
                        {t(`stages.${direction}`)}
                      </button>
                    </form>
                  ))}
                </div>
                <form action={deleteStage}>
                  <input type="hidden" name="stage" value={s.id} />
                  <button type="submit" className={buttonDanger} disabled={locked || s.deals > 0}
                    title={locked ? t("stages.lockedHint") : s.deals > 0 ? t("stages.inUseHint") : undefined}>
                    {t("stages.delete")}
                  </button>
                </form>
              </li>
            );
          })}
        </ol>
      </Panel>

      <Panel title={t("stages.addTitle")} className="mt-5">
        <form action={addStage} className="flex flex-wrap items-end gap-3">
          <Field label={t("stages.name")} className="min-w-48 flex-1">
            <input name="name" required maxLength={60} className={input} />
          </Field>
          <Field label={t("stages.kind")}>
            <select name="outcome" defaultValue="open" className={input}>
              {outcomes.map((o) => <option key={o} value={o}>{t(`stages.outcomes.${o}`)}</option>)}
            </select>
          </Field>
          <button type="submit" className={buttonPrimary}>{t("stages.add")}</button>
        </form>
        <p className="mt-3 text-xs text-ink-3">{t("stages.addHint")}</p>
      </Panel>
    </>
  );
}
