// What the AI spending alerts say. The words live in messages/en.json under
// "ai.alerts". They go to superadmins (llm.manage) through notify(), so they
// follow the same rules as every alert: say what happened and link the page;
// they hold only the month's figures, never anything from a conversation.
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { formatMicroUsd } from "./cost";

const t = createTranslator({ locale: "en", messages, namespace: "ai.alerts" });

export type SpendAlert = { title: string; body: string; link: string };

// event: alert_<percent>, paused or projected_over (src/lib/ai/cap.ts).
export function spendAlert(event: string, figures: { spendMicro: number; capCents: number; projectedMicro?: number }): SpendAlert {
  const spend = formatMicroUsd(figures.spendMicro);
  const cap = `$${(figures.capCents / 100).toFixed(2)}`;
  const link = "/team/ai/spending";
  if (event === "paused") return { title: t("paused.title"), body: t("paused.body", { spend, cap }), link };
  if (event === "projected_over") {
    const projected = formatMicroUsd(figures.projectedMicro ?? 0);
    return { title: t("projected.title"), body: t("projected.body", { projected, cap }), link };
  }
  const percent = Number(event.replace("alert_", "")) || 0;
  return { title: t("threshold.title", { percent }), body: t("threshold.body", { spend, cap }), link };
}
