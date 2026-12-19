// /team/ai/models: the models the portal may call, with their prices in
// dollars per million tokens (fresh input, output, input read from the
// cache) and the day the prices were last checked. Editing a price changes
// only future calls: each cost row keeps the prices it was worked out with.
// Needs llm.manage.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, listModels } from "@/lib/ai/queries";
import { readAiNotices } from "@/lib/ai/notices";
import { saveModelPricesAction } from "@/lib/ai/actions";
import { MICRO_PER_DOLLAR } from "@/lib/ai/cost";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { Panel, buttonSecondary, input } from "@/components/team/parts";
import { DateField } from "@/components/ui/date-field";

// A price as the field shows it: "4", "0.075".
const dollars = (micro: number) => String(micro / MICRO_PER_DOLLAR);

export default async function ModelsPage({ searchParams }: PageProps<"/team/ai/models">) {
  await guardPage("/team/ai/models");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("ai.models");
  const models = await listModels();
  // Computers (xl): one row per model, like a spreadsheet. Smaller screens:
  // each model becomes a small card, with a caption over each box.
  const wide = "xl:grid-cols-[minmax(10rem,1.4fr)_repeat(3,minmax(5rem,1fr))_9.5rem_4.5rem_auto]";
  const grid = `grid grid-cols-3 items-end gap-3 xl:items-center ${wide}`;
  // The caption over a box; hidden on computers, where the header row names the columns.
  const cap = "text-xs text-ink-3 xl:hidden";

  return (
    <AiFrame tab="models" manage notices={readAiNotices(await searchParams)}>
      <Panel>
        <div className={`hidden ${wide} items-center gap-3 border-b border-hair pb-3 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3 xl:grid`}>
          <span>{t("model")}</span>
          <span>{t("input")}</span>
          <span>{t("output")}</span>
          <span>{t("cached")}</span>
          <span>{t("checked")}</span>
          <span>{t("active")}</span>
          <span />
        </div>
        <ul className="divide-y divide-hair">
          {models.map((m) => (
            <li key={m.id}>
              {/* One small form per model: saving one row never touches another. */}
              <form action={saveModelPricesAction} className={`${grid} py-3`}>
                <input type="hidden" name="id" value={m.id} />
                <span className="col-span-3 min-w-0 xl:col-span-1">
                  <span className="block font-medium">{m.name}</span>
                  <span className="block font-mono text-xs text-ink-3">{t(`providers.${m.provider}`)} · {m.api_model_id}</span>
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span aria-hidden="true" className={cap}>{t("input")}</span>
                  <input name="input" defaultValue={dollars(m.input_micro_usd)} inputMode="decimal" required
                    aria-label={t("inputLabel", { name: m.name })} className={input} />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span aria-hidden="true" className={cap}>{t("output")}</span>
                  <input name="output" defaultValue={dollars(m.output_micro_usd)} inputMode="decimal" required
                    aria-label={t("outputLabel", { name: m.name })} className={input} />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span aria-hidden="true" className={cap}>{t("cached")}</span>
                  <input name="cached" defaultValue={dollars(m.cached_micro_usd)} inputMode="decimal" required
                    aria-label={t("cachedLabel", { name: m.name })} className={input} />
                </span>
                <span className="col-span-2 flex min-w-0 flex-col gap-1 xl:col-span-1">
                  <span aria-hidden="true" className={cap}>{t("checked")}</span>
                  <DateField name="checked" defaultValue={m.prices_checked_on} required aria-label={t("checkedLabel", { name: m.name })} className={input} />
                </span>
                <span className="flex items-center gap-2 pb-2 xl:justify-self-center xl:pb-0">
                  <input type="checkbox" name="active" defaultChecked={m.active}
                    aria-label={t("activeLabel", { name: m.name })} className="size-4" />
                  <span aria-hidden="true" className={cap}>{t("active")}</span>
                </span>
                <button type="submit" className={`${buttonSecondary} col-span-3 xl:col-span-1`}>{t("save")}</button>
              </form>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-ink-3">{t("note")}</p>
      </Panel>
    </AiFrame>
  );
}
