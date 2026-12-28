// "Download your company's data": a button that builds an export, and the
// recent exports with their download links (60-second links made by
// src/app/api/exports/[id]/route.ts). Used on the client's Files page (an
// Owner, for their own company) and on the team's Data retention page.
// The database decides who may export (data.export); the pages show this
// panel only to people who may.
import { getFormatter, getTranslations } from "next-intl/server";
import { startExportAction } from "@/lib/retention/actions";
import type { ExportRow } from "@/lib/retention/queries";

const button =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-blue px-3.5 py-2 text-sm font-medium text-white hover:opacity-90";

export async function ExportPanel({ orgId, exports, back, companies }: {
  orgId?: string;                // the company (client side); the team picks one instead
  exports: ExportRow[];
  back: "/files" | "/team/data-retention";
  companies?: { id: string; name: string }[];
}) {
  const t = await getTranslations("retention.export");
  const format = await getFormatter();
  const day = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const names = new Map((companies ?? []).map((c) => [c.id, c.name]));

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-2">{t("intro")}</p>
      <form action={startExportAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="back" value={back} />
        {orgId ? <input type="hidden" name="org" value={orgId} /> : (
          // max-w-full: a long client name must not push the page wider than a phone.
          <label className="flex max-w-full flex-col gap-1">
            <span className="text-xs text-ink-3">{t("company")}</span>
            <select name="org" required className="max-w-full rounded-lg border border-hair bg-surface-2 px-3 py-2 text-sm">
              {(companies ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        <button type="submit" className={button}>{t("build")}</button>
      </form>
      <p className="text-xs text-ink-3">{t("limits")}</p>
      {exports.length > 0 && (
        <ul className="flex flex-col divide-y divide-hair border-t border-hair text-sm">
          {exports.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="flex-1">
                {!orgId && <span className="font-medium">{names.get(e.org_id) ?? t("someCompany")} · </span>}
                {t("built", { date: day(e.created_at) })}
              </span>
              <span className="text-ink-3">{t(`status.${e.status as "ready"}`)}</span>
              {e.status === "ready" && new Date(e.expires_at) > new Date() && (
                <a href={`/api/exports/${e.id}`} className="font-medium text-blue hover:underline">
                  {t("download", { date: day(e.expires_at) })}
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
