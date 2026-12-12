// The company's hourly rate on the client's Settings > Alerts page, next to
// the "Results and reports" alert. The monthly value report values the time
// the automations saved at this rate (default $75). Shown only to people
// who may change it (org.settings: the client Owner), never while the team
// views the portal as the client. The rate is saved by saveHourlyRate
// (src/lib/reports/actions.ts), which the database checks and audits.
import { getTranslations } from "next-intl/server";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { getReportOrg } from "@/lib/reports/queries";
import { saveHourlyRate } from "@/lib/reports/actions";
import { money } from "@/lib/email/templates/value-report";

const RESULTS = ["saved", "invalid", "notAllowed", "failed"] as const;

export async function HourlyRatePanel({ result }: { result?: string }) {
  const current = await getCurrentOrg();
  if (!current || !(await can("org.settings", current.id))) return null;
  const org = await getReportOrg(current.id);
  if (!org) return null;
  const t = await getTranslations("valueReport.settings");
  const shown = RESULTS.find((k) => k === result);
  return (
    <section aria-labelledby="hourly-rate" className="flex flex-col gap-3 rounded-2xl border border-hair bg-surface-2 p-5">
      <h2 id="hourly-rate" className="font-display text-lg font-semibold">{t("title")}</h2>
      <p className="text-sm text-ink-2">{t("body", { rate: money(org.hourlyRateCents) })}</p>
      {shown && (
        <p role={shown === "saved" ? "status" : "alert"} className={`text-sm ${shown === "saved" ? "text-ink-2" : "text-red"}`}>
          {t(`result.${shown}`)}
        </p>
      )}
      <form action={saveHourlyRate} className="flex items-end gap-2">
        <input type="hidden" name="org" value={org.id} />
        <label className="flex flex-1 flex-col gap-1">
          <span className="text-xs text-ink-3">{t("label")}</span>
          <input name="rate" inputMode="decimal" required defaultValue={(org.hourlyRateCents / 100).toFixed(2)}
            className="w-full rounded-lg border border-hair bg-surface px-3 py-2 text-sm focus:border-blue focus:outline-none" />
        </label>
        <button type="submit" className="rounded-lg bg-blue px-3.5 py-2 text-sm font-medium text-white hover:opacity-90">{t("save")}</button>
      </form>
    </section>
  );
}
