// /team/ai/results: what each model brings in, per AI job (plan "AI costs
// and results", "Results per model"). For each job and model, over the
// conversations STARTED in the chosen period: how many, what they cost, the
// average time to the first reply, how often each outcome happened, and
// what each success cost in AI (for the site chat: per booked Clarity
// Session). Practice runs are left out of every number here; their cost is
// shown on its own line. Needs llm.manage.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, listModels } from "@/lib/ai/queries";
import { PERIODS, listResults, parsePeriod } from "@/lib/ai/results-queries";
import { JOB_GOALS, JOB_OUTCOMES, costPer, goalCount, rate } from "@/lib/ai/results";
import { AI_JOBS } from "@/lib/ai/jobs";
import { formatMicroUsd } from "@/lib/ai/cost";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { RateBar } from "@/components/ai/results-bits";
import { Empty, Panel, Pill } from "@/components/team/parts";

const num = (n: number) => n.toLocaleString("en-US");

export default async function ResultsPage({ searchParams }: PageProps<"/team/ai/results">) {
  await guardPage("/team/ai/results");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("aiResults");
  const period = parsePeriod((await searchParams).period);
  const [models, results] = await Promise.all([listModels({ all: true }), listResults(period)]);
  const name = (id: string) => models.find((m) => m.id === id)?.name ?? t("unknownModel");
  const th = "pb-3 pr-4 font-normal";

  return (
    <AiFrame tab="results" manage>
      {/* The period: plain links that reload the page with the choice in the address. */}
      <nav aria-label={t("period.label")} className="mb-5 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-3">{t("period.label")}</span>
        {PERIODS.map((p) => (
          <Link key={p} href={`/team/ai/results?period=${p}`} aria-current={p === period ? "page" : undefined}
            className={`rounded-full border px-3 py-1 ${p === period ? "border-blue/50 bg-blue/10 text-blue" : "border-hair text-ink-2 hover:text-ink"}`}>
            {t(`period.${p}`)}
          </Link>
        ))}
      </nav>

      <p className="mb-5 text-sm text-ink-3">
        {t("practiceLine", { count: results.practice.conversations, cost: formatMicroUsd(results.practice.costMicro) })}
      </p>

      <div className="flex flex-col gap-5">
        {AI_JOBS.map((job) => {
          const rows = results.models.filter((m) => m.job === job);
          const outcomes = JOB_OUTCOMES[job];
          const goal = JOB_GOALS[job]?.[0];
          const total = rows.reduce((s, m) => s + m.costMicro, 0);
          return (
            <Panel key={job} title={t(`jobs.${job}`)} pill={<Pill tone="blue">{formatMicroUsd(total)}</Pill>}>
              {rows.length === 0 ? <Empty>{t("none")}</Empty> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                        <th className={th}>{t("col.model")}</th>
                        <th className={`${th} text-right`}>{t("col.conversations")}</th>
                        <th className={`${th} text-right`}>{t("col.cost")}</th>
                        <th className={`${th} text-right`}>{t("col.perConversation")}</th>
                        <th className={`${th} text-right`}>{t("col.firstReply")}</th>
                        {outcomes.map((o) => <th key={o} className={th}>{t(`outcomes.${o}`)}</th>)}
                        {goal && <th className="pb-3 text-right font-normal">{t(`costPer.${goal}`)}</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hair">
                      {rows.map((m) => (
                        <tr key={m.modelId}>
                          <td className="py-2 pr-4">{name(m.modelId)}</td>
                          <td className="py-2 pr-4 text-right font-mono">{num(m.conversations)}</td>
                          <td className="py-2 pr-4 text-right font-mono">{formatMicroUsd(m.costMicro)}</td>
                          <td className="py-2 pr-4 text-right font-mono">{formatMicroUsd(costPer(m.costMicro, m.conversations) ?? 0)}</td>
                          <td className="py-2 pr-4 text-right font-mono">
                            {m.firstReplyMs === null ? "–" : t("ms", { ms: num(m.firstReplyMs) })}
                          </td>
                          {outcomes.map((o) => (
                            <td key={o} className="py-2 pr-4">
                              <span className="mb-0.5 block text-xs text-ink-3">{num(m.outcomes[o] ?? 0)}</span>
                              <RateBar value={rate(m.outcomes[o] ?? 0, m.conversations)}
                                tone={o === "handed_off" || o === "discarded" || o === "left_early" ? "amber" : "blue"}
                                label={t("rateLabel", { outcome: t(`outcomes.${o}`), model: name(m.modelId) })} />
                            </td>
                          ))}
                          {goal && (
                            <td className="py-2 text-right font-mono">
                              {(() => {
                                const per = costPer(m.costMicro, goalCount(m, goal));
                                return per === null ? "–" : formatMicroUsd(per);
                              })()}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {rows.length > 0 && outcomes.length > 0 && <p className="mt-3 text-xs text-ink-3">{t(`notes.${job}`)}</p>}
            </Panel>
          );
        })}
      </div>
      <p className="mt-5 text-xs text-ink-3">{t("volumeNote")}</p>
    </AiFrame>
  );
}
