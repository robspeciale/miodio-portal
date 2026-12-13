// /team/ai/costs: the cost log. Every AI call of one month (newest 200
// listed), filterable by job and model, with the totals per model for the
// whole month (with donuts of the cost per model and per job). Each row's cost was worked out at the prices in force when
// the call was made. llm.manage or ops.view; read-only for everyone.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { USAGE_PAGE, aiAccess, listModels, listUsage, parseUsageFilters } from "@/lib/ai/queries";
import { USAGE_JOBS } from "@/lib/ai/jobs";
import { formatMicroUsd } from "@/lib/ai/cost";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { Empty, Field, Panel, Pill, buttonPrimary, input } from "@/components/team/parts";
import { DonutChart } from "@/components/charts/donut-chart";

const num = (n: number) => n.toLocaleString("en-US");

export default async function CostsPage({ searchParams }: PageProps<"/team/ai/costs">) {
  await guardPage("/team/ai/costs");
  const access = await aiAccess();
  if (!access.read) return <AiNotAllowed />;
  const t = await getTranslations("ai.costs");
  const format = await getFormatter();
  const filters = parseUsageFilters(await searchParams);
  const [models, usage] = await Promise.all([listModels(), listUsage(filters)]);
  const name = (id: string) => models.find((m) => m.id === id)?.name ?? t("unknownModel");
  const th = "pb-3 pr-4 font-normal";
  // The per-job donut: hidden when one job is picked (it would be one slice).
  const jobs = filters.job ? [] : usage.byJob.filter((j) => j.cost_micro_usd > 0);
  const jobsTotal = jobs.reduce((sum, j) => sum + j.cost_micro_usd, 0);

  return (
    <AiFrame tab="costs" manage={access.manage}>
      {/* The filters: a plain form that reloads the page with the choices in the address. */}
      <form method="get" action="/team/ai/costs" className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-hair bg-surface p-4">
        <Field label={t("month")} className="w-40">
          <input type="month" name="month" defaultValue={filters.month.slice(0, 7)} className={input} />
        </Field>
        <Field label={t("job")} className="w-56">
          <select name="job" defaultValue={filters.job ?? ""} className={input}>
            <option value="">{t("anyJob")}</option>
            {USAGE_JOBS.map((j) => <option key={j} value={j}>{t(`jobs.${j}`)}</option>)}
          </select>
        </Field>
        <Field label={t("model")} className="w-56">
          <select name="model" defaultValue={filters.model ?? ""} className={input}>
            <option value="">{t("anyModel")}</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Field>
        <button type="submit" className={buttonPrimary}>{t("apply")}</button>
        <Link href="/team/ai/costs" className="py-2 text-sm text-ink-3 hover:text-ink">{t("clear")}</Link>
      </form>

      <Panel title={t("totalsTitle")} pill={<Pill tone="blue">{formatMicroUsd(usage.total)}</Pill>} className="mb-5">
        {usage.byModel.length === 0 ? <Empty>{t("none")}</Empty> : (
          <>
          {/* Where the month's money went: per model and per job (donuts),
              above the exact numbers. A donut shows only with two or more parts. */}
          {(usage.byModel.filter((m) => m.cost_micro_usd > 0).length > 1 || jobs.length > 1) && (
            <div className="mb-5 grid gap-6 border-b border-hair pb-5 lg:grid-cols-2">
              {usage.byModel.filter((m) => m.cost_micro_usd > 0).length > 1 && (
                <div>
                  <h3 className="mb-3 text-sm font-medium text-ink-2">{t("shareTitle")}</h3>
                  <DonutChart label={t("shareChart")} testId="ai-cost-share" total={formatMicroUsd(usage.total)} totalLabel={t("shareTotal")}
                    slices={usage.byModel.map((m) => ({ label: name(m.model_id), value: m.cost_micro_usd, display: formatMicroUsd(m.cost_micro_usd) }))} />
                </div>
              )}
              {jobs.length > 1 && (
                <div>
                  <h3 className="mb-3 text-sm font-medium text-ink-2">{t("jobShareTitle")}</h3>
                  <DonutChart label={t("jobShareChart")} testId="ai-job-share" total={formatMicroUsd(jobsTotal)} totalLabel={t("shareTotal")}
                    slices={jobs.map((j) => ({ label: t(`jobs.${j.job}`), value: j.cost_micro_usd, display: formatMicroUsd(j.cost_micro_usd) }))} />
                </div>
              )}
            </div>
          )}
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                <th className={th}>{t("col.model")}</th>
                <th className={`${th} text-right`}>{t("col.calls")}</th>
                <th className={`${th} text-right`}>{t("col.input")}</th>
                <th className={`${th} text-right`}>{t("col.cached")}</th>
                <th className={`${th} text-right`}>{t("col.output")}</th>
                <th className="pb-3 text-right font-normal">{t("col.cost")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hair font-mono">
              {usage.byModel.map((m) => (
                <tr key={m.model_id}>
                  <td className="py-2 pr-4 font-sans">{name(m.model_id)}</td>
                  <td className="py-2 pr-4 text-right">{num(m.calls)}</td>
                  <td className="py-2 pr-4 text-right">{num(m.input_tokens)}</td>
                  <td className="py-2 pr-4 text-right">{num(m.cached_input_tokens)}</td>
                  <td className="py-2 pr-4 text-right">{num(m.output_tokens)}</td>
                  <td className="py-2 text-right">{formatMicroUsd(m.cost_micro_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          </>
        )}
      </Panel>

      <Panel title={t("callsTitle")}>
        {usage.list.length === 0 ? <Empty>{t("none")}</Empty> : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                <th className={th}>{t("col.when")}</th>
                <th className={th}>{t("col.job")}</th>
                <th className={th}>{t("col.model")}</th>
                <th className={`${th} text-right`}>{t("col.input")}</th>
                <th className={`${th} text-right`}>{t("col.cached")}</th>
                <th className={`${th} text-right`}>{t("col.output")}</th>
                <th className={`${th} text-right`}>{t("col.firstReply")}</th>
                <th className="pb-3 text-right font-normal">{t("col.cost")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hair">
              {usage.list.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 pr-4 font-mono text-xs text-ink-3">
                    {format.dateTime(new Date(r.at), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </td>
                  <td className="py-2 pr-4">{t(`jobs.${r.job}`)}</td>
                  <td className="py-2 pr-4">
                    <span className="flex flex-wrap items-center gap-1.5">
                      {name(r.model_id)}
                      {r.is_backup && <Pill tone="amber">{t("backup")}</Pill>}
                      {r.is_saver && <Pill tone="ice">{t("saver")}</Pill>}
                    </span>
                  </td>
                  <td className="py-2 pr-4 text-right font-mono">{num(r.input_tokens)}</td>
                  <td className="py-2 pr-4 text-right font-mono">{num(r.cached_input_tokens)}</td>
                  <td className="py-2 pr-4 text-right font-mono">{num(r.output_tokens)}</td>
                  <td className="py-2 pr-4 text-right font-mono">{r.first_reply_ms === null ? "–" : t("ms", { ms: num(r.first_reply_ms) })}</td>
                  <td className="py-2 text-right font-mono">{formatMicroUsd(r.cost_micro_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {usage.list.length === USAGE_PAGE && <p className="mt-3 text-xs text-ink-3">{t("onlyNewest", { count: USAGE_PAGE })}</p>}
      </Panel>
    </AiFrame>
  );
}
