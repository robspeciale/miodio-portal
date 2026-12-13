// /team/ai/practice: practice runs (Build spec flow 11 step 11; plan
// "Practice runs"). A superadmin chats with any model as a pretend visitor,
// or replays a saved set of pretend-visitor messages against it. Practice
// conversations count toward the monthly cap and never toward results, and
// they create no lead, booking or email. The saved sets are kept here too
// (public.ai_practice_sets). Needs llm.manage.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, getSettings, listAssignments, listModels } from "@/lib/ai/queries";
import { listPracticeSets } from "@/lib/ai/results-queries";
import { PRACTICE_JOBS, PRACTICE_MAX_MESSAGES } from "@/lib/ai/practice";
import { readResultsNotices } from "@/lib/ai/results-notices";
import { deletePracticeSetAction, runPracticeAction, savePracticeSetAction } from "@/lib/ai/results-actions";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { ResultsNotices } from "@/components/ai/results-bits";
import { PracticeRunner } from "@/components/ai/practice-runner";
import { Empty, Field, Panel, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";

// The form fields of one set (adding or changing it).
async function SetFields({ set }: { set?: { name: string; job: string; messages: string[] } }) {
  const t = await getTranslations("aiResults.practice");
  return (
    <>
      <Field label={t("setName")}>
        <input name="name" required maxLength={120} defaultValue={set?.name} className={input} />
      </Field>
      <Field label={t("job")}>
        <select name="job" defaultValue={set?.job} className={input}>
          {PRACTICE_JOBS.map((j) => <option key={j} value={j}>{t(`jobs.${j}`)}</option>)}
        </select>
      </Field>
      <Field label={t("setMessages", { max: PRACTICE_MAX_MESSAGES })} className="md:col-span-2">
        <textarea name="messages" required rows={5} defaultValue={set?.messages.join("\n")} className={input} />
      </Field>
    </>
  );
}

export default async function PracticePage({ searchParams }: PageProps<"/team/ai/practice">) {
  await guardPage("/team/ai/practice");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("aiResults.practice");
  const [models, sets, assignments, settings] = await Promise.all([
    listModels(), listPracticeSets(), listAssignments(), getSettings(),
  ]);
  // Each job's current model is the runner's first choice.
  const defaultModels = Object.fromEntries(PRACTICE_JOBS.map((j) =>
    [j, assignments.find((a) => a.job === j)?.model_id ?? settings?.default_model_id ?? ""]));

  return (
    <AiFrame tab="practice" manage>
      <ResultsNotices {...readResultsNotices(await searchParams)} />
      <div className="flex flex-col gap-5">
        <Panel title={t("runTitle")}>
          <PracticeRunner action={runPracticeAction} jobs={[...PRACTICE_JOBS]}
            models={models.filter((m) => m.active).map((m) => ({ id: m.id, name: m.name }))}
            sets={sets.map((s) => ({ id: s.id, name: s.name, job: s.job }))} defaultModels={defaultModels} />
        </Panel>

        <Panel title={t("setsTitle")}>
          {sets.length === 0 ? <Empty>{t("noSets")}</Empty> : (
            <ul className="mb-5 divide-y divide-hair">
              {sets.map((s) => (
                <li key={s.id} className="py-3">
                  <details>
                    <summary className="cursor-pointer text-sm">
                      <span className="font-medium">{s.name}</span>
                      <span className="text-ink-3"> · {t(`jobs.${s.job}`)} · {t("messageCount", { count: s.messages.length })}</span>
                    </summary>
                    <form action={savePracticeSetAction} className="mt-3 grid gap-3 md:grid-cols-2">
                      <input type="hidden" name="id" value={s.id} />
                      <SetFields set={s} />
                      <div className="md:col-span-2"><button type="submit" className={buttonSecondary}>{t("saveSet")}</button></div>
                    </form>
                    <form action={deletePracticeSetAction} className="mt-2">
                      <input type="hidden" name="id" value={s.id} />
                      <button type="submit" className={buttonDanger}>{t("removeSet")}</button>
                    </form>
                  </details>
                </li>
              ))}
            </ul>
          )}
          <h3 className="mb-3 text-sm font-semibold">{t("addSet")}</h3>
          <form action={savePracticeSetAction} className="grid gap-3 md:grid-cols-2">
            <SetFields />
            <div className="md:col-span-2"><button type="submit" className={buttonPrimary}>{t("addSetButton")}</button></div>
          </form>
        </Panel>
      </div>
    </AiFrame>
  );
}
