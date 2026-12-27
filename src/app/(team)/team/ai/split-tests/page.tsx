// /team/ai/split-tests: split tests between two models for one AI job
// (Build spec flow 11 steps 2 and 10; plan "Split tests").
//   * Start a test: a job, model A, model B, the share of NEW conversations
//     sent to B, and the outcome it is judged on. Each conversation stays
//     on its model for its whole life (src/lib/ai/picking.ts).
//   * Each running test compares both sides on cost per conversation, time
//     to first reply and the outcome, with the chance that B beats A. A
//     leader is named only at 95%; below that it says "too early to call".
//   * A test pauses while the saver model is on or the AI is paused.
//   * Only a superadmin ends a test and picks the winner, which becomes the
//     job's model. Nothing switches by itself.
// Needs llm.manage.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, getMonth, getSettings, listAssignments, listModels } from "@/lib/ai/queries";
import { listExperiments } from "@/lib/ai/results-queries";
import { GOALS, SPLIT_JOBS, compareArms, costPer, goalCount, rate, type Goal, type Totals } from "@/lib/ai/results";
import { isPaused, isSaverOn } from "@/lib/ai/cap";
import { formatMicroUsd } from "@/lib/ai/cost";
import { readResultsNotices } from "@/lib/ai/results-notices";
import { endExperimentAction, startExperimentAction } from "@/lib/ai/results-actions";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { RateBar, ResultsNotices } from "@/components/ai/results-bits";
import { Empty, Field, Panel, Pill, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";

const num = (n: number) => n.toLocaleString("en-US");

export default async function SplitTestsPage({ searchParams }: PageProps<"/team/ai/split-tests">) {
  await guardPage("/team/ai/split-tests");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("aiResults");
  const format = await getFormatter();
  const [models, tests, settings, month, assignments] = await Promise.all([
    listModels({ all: true }), listExperiments(), getSettings(), getMonth(), listAssignments(),
  ]);
  const name = (id: string | null) => models.find((m) => m.id === id)?.name ?? t("unknownModel");
  const running = tests.filter((x) => x.status === "running");
  const ended = tests.filter((x) => x.status === "ended");
  // Tests pause while the saver is on or the AI is paused (cap reached).
  const pausedBy = !settings ? null
    : isPaused(month.spend, settings) ? "cap" : isSaverOn(month.spend, settings) ? "saver" : null;
  const active = models.filter((m) => m.active);
  const date = (iso: string) => format.dateTime(new Date(iso), { year: "numeric", month: "short", day: "numeric" });
  const th = "pb-3 pr-4 font-normal";

  // One side's line in the comparison table.
  const side = (label: string, modelId: string, totals: Totals, goal: Goal) => {
    const hits = goalCount(totals, goal);
    return (
      <tr>
        <td className="py-2 pr-4"><span className="font-mono text-xs text-ink-3">{label}</span> {name(modelId)}</td>
        <td className="py-2 pr-4 text-right font-mono">{num(totals.conversations)}</td>
        <td className="py-2 pr-4 text-right font-mono">{formatMicroUsd(totals.costMicro)}</td>
        <td className="py-2 pr-4 text-right font-mono">{formatMicroUsd(costPer(totals.costMicro, totals.conversations) ?? 0)}</td>
        <td className="py-2 pr-4 text-right font-mono">{totals.firstReplyMs === null ? "–" : t("ms", { ms: num(totals.firstReplyMs) })}</td>
        <td className="py-2 pr-4 text-right font-mono">{num(hits)}</td>
        <td className="py-2 pr-4"><RateBar value={rate(hits, totals.conversations)} label={t("rateLabel", { outcome: t(`goals.${goal}`), model: name(modelId) })} /></td>
        <td className="py-2 text-right font-mono">{(() => { const p = costPer(totals.costMicro, hits); return p === null ? "–" : formatMicroUsd(p); })()}</td>
      </tr>
    );
  };

  return (
    <AiFrame tab="split-tests" manage>
      <ResultsNotices {...readResultsNotices(await searchParams)} />
      {pausedBy && running.length > 0 && (
        <p role="status" className="mb-5 rounded-xl border border-amber/40 bg-amber/10 px-4 py-2.5 text-sm">{t(`split.pausedBy.${pausedBy}`)}</p>
      )}

      <div className="flex flex-col gap-5">
        {running.length === 0 && <Panel title={t("split.runningTitle")}><Empty>{t("split.noneRunning")}</Empty></Panel>}
        {running.map((x) => {
          const verdict = compareArms(
            { successes: goalCount(x.a, x.outcome), total: x.a.conversations },
            { successes: goalCount(x.b, x.outcome), total: x.b.conversations },
          );
          const leader = verdict.leader === "a" ? name(x.model_a_id) : verdict.leader === "b" ? name(x.model_b_id) : null;
          return (
            <Panel key={x.id} title={t(`jobs.${x.job}`)}
              pill={<Pill tone={pausedBy ? "amber" : "blue"}>{pausedBy ? t("split.paused") : t("split.running")}</Pill>}>
              <p className="mb-3 text-sm text-ink-2">
                {t("split.summary", { share: x.share_b_percent, b: name(x.model_b_id), goal: t(`goals.${x.outcome}`), date: date(x.started_at) })}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                      <th className={th}>{t("col.model")}</th>
                      <th className={`${th} text-right`}>{t("col.conversations")}</th>
                      <th className={`${th} text-right`}>{t("col.cost")}</th>
                      <th className={`${th} text-right`}>{t("col.perConversation")}</th>
                      <th className={`${th} text-right`}>{t("col.firstReply")}</th>
                      <th className={`${th} text-right`}>{t(`goals.${x.outcome}`)}</th>
                      <th className={th}>{t("col.rate")}</th>
                      <th className="pb-3 text-right font-normal">{t(`costPer.${x.outcome}`)}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hair">
                    {side("A", x.model_a_id, x.a, x.outcome)}
                    {side("B", x.model_b_id, x.b, x.outcome)}
                  </tbody>
                </table>
              </div>
              <p className="mt-4 text-sm" data-testid="split-verdict">
                <span className="font-mono">{t("split.chance", { chance: Math.round(verdict.probBBeatsA * 100), b: name(x.model_b_id), a: name(x.model_a_id) })}</span>
                {" · "}
                {leader ? <strong>{t("split.leader", { model: leader })}</strong> : <strong>{t("split.tooEarly")}</strong>}
              </p>
              <p className="mt-1 text-xs text-ink-3">{t("split.verdictNote")}</p>

              {/* Ending: a person picks the winner. Nothing switches by itself. */}
              <form action={endExperimentAction} className="mt-4 flex flex-wrap items-center gap-4 border-t border-hair pt-4 text-sm">
                <input type="hidden" name="id" value={x.id} />
                <span className="text-ink-3">{t("split.endLabel")}</span>
                <label className="flex items-center gap-2"><input type="radio" name="winner" value="a" required /> {t("split.winner", { model: name(x.model_a_id) })}</label>
                <label className="flex items-center gap-2"><input type="radio" name="winner" value="b" /> {t("split.winner", { model: name(x.model_b_id) })}</label>
                <label className="flex items-center gap-2"><input type="radio" name="winner" value="none" /> {t("split.noWinner")}</label>
                <button type="submit" className={buttonSecondary}>{t("split.end")}</button>
              </form>
            </Panel>
          );
        })}

        <Panel title={t("split.startTitle")}>
          <form action={startExperimentAction} className="grid gap-3 md:grid-cols-3">
            <Field label={t("split.job")}>
              <select name="job" required className={input}>
                {SPLIT_JOBS.map((j) => <option key={j} value={j}>{t(`jobs.${j}`)}</option>)}
              </select>
            </Field>
            <Field label={t("split.modelA")}>
              <select name="modelA" required className={input}
                defaultValue={assignments.find((a) => a.job === SPLIT_JOBS[0])?.model_id ?? settings?.default_model_id ?? ""}>
                {active.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </Field>
            <Field label={t("split.modelB")}>
              <select name="modelB" required className={input}>
                {active.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </Field>
            <Field label={t("split.share")}>
              <input type="number" name="share" min={1} max={99} defaultValue={50} required className={input} />
            </Field>
            <Field label={t("split.outcome")} className="md:col-span-2">
              <select name="outcome" required className={input}>
                {(Object.keys(GOALS) as Goal[]).map((g) => <option key={g} value={g}>{t(`split.goalOption.${g}`)}</option>)}
              </select>
            </Field>
            <div className="md:col-span-3 flex flex-wrap items-center gap-3">
              <button type="submit" className={buttonPrimary}>{t("split.start")}</button>
              <span className="text-xs text-ink-3">{t("split.startNote")}</span>
            </div>
          </form>
        </Panel>

        <Panel title={t("split.endedTitle")}>
          {ended.length === 0 ? <Empty>{t("split.noneEnded")}</Empty> : (
            <ul className="divide-y divide-hair text-sm">
              {ended.map((x) => (
                <li key={x.id} className="py-2">
                  <span className="font-medium">{t(`jobs.${x.job}`)}</span>{" · "}
                  {name(x.model_a_id)} / {name(x.model_b_id)}{" · "}
                  <span className="text-ink-3">{date(x.started_at)} – {x.ended_at ? date(x.ended_at) : ""}</span>{" · "}
                  {x.winner_model_id ? t("split.wonBy", { model: name(x.winner_model_id) }) : t("split.noWinnerPicked")}
                  {" · "}<span className="font-mono text-xs text-ink-3">
                    {t("split.endedCounts", { a: num(x.a.conversations), b: num(x.b.conversations) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </AiFrame>
  );
}
