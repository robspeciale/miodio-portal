// /team/audit: the audit log. Every sensitive action, who did it, when, from
// where, and (opened) which columns changed. Filter by company, person,
// action and dates; newest first, 50 at a time; export the filtered entries
// as a CSV file.
//
// Who may see it: audit.view (admins and superadmins, after two-factor),
// from public.role_permissions (migration 20261208000100). The database
// enforces the same rule on every row, so this page cannot show more.
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import {
  type AuditRow, listAuditEntries, listCompanies, listTeamEmails, lookupNames,
} from "@/lib/audit/queries";
import {
  type AuditFilters, detailLines, encodeCursor, filtersToParams, ipSourceKey, parseCursor, parseFilters,
} from "@/lib/audit/filters";
import { inputClass } from "@/components/auth/form-bits";
import { DateField } from "@/components/ui/date-field";

const PAGE_SIZE = 50;

// Shortcuts above the list: a click filters by these actions.
const QUICK = [
  { key: "vaultReveals", action: "vault.reveal" },
  { key: "viewAs", action: "view_as" },
  { key: "exports", action: "audit.export" },
] as const;

// Suggestions for the action filter (any other text works too).
const ACTION_SUGGESTIONS = [
  "view_as", "view_as.start", "view_as.end", "view_as.page", "vault", "vault.reveal", "audit.export",
  "approvals.decide", "organizations", "org_members", "staff_members", "permission_overrides",
];

export default async function AuditPage({ searchParams }: PageProps<"/team/audit">) {
  await guardPage("/team/audit");
  const t = await getTranslations("audit");
  const params = await searchParams;

  const frame = (body: ReactNode, actions?: ReactNode) => (
    <main className="mx-auto flex min-h-dvh max-w-[1600px] flex-col gap-6 px-6 py-8 lg:px-10">
      <div className="flex items-center justify-between gap-4">
        <nav aria-label={t("breadcrumb")} className="text-sm text-ink-3">
          <Link href="/team" className="hover:text-ink">{t("crumbTeam")}</Link>
          <span aria-hidden="true"> › </span>
          <span>{t("crumbAdmin")}</span>
          <span aria-hidden="true"> › </span>
          <span className="text-ink">{t("title")}</span>
        </nav>
        {actions}
      </div>
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="mt-2 max-w-3xl text-ink-2">{t("subtitle")}</p>
      </header>
      {body}
    </main>
  );

  if (!(await can("audit.view"))) {
    return frame(<p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("notAllowed")}</p>);
  }

  const filters = parseFilters(params);
  const cursor = parseCursor(params.cursor);
  const [{ rows, more }, companies, team] = await Promise.all([
    listAuditEntries(filters, cursor, PAGE_SIZE),
    listCompanies(),
    listTeamEmails(),
  ]);
  const names = await lookupNames(rows);
  const filterParams = filtersToParams(filters);
  const link = (extra: Record<string, string>) => `/team/audit?${new URLSearchParams({ ...filterParams, ...extra })}`;
  const last = rows.at(-1);

  // The Export button posts the current filters to the export route.
  const exportForm = (
    <form method="post" action="/team/audit/export">
      {Object.entries(filterParams).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <button type="submit" className="rounded-xl border border-hair bg-surface px-4 py-2 text-sm font-medium hover:border-ink-3">
        {t("export")}
      </button>
    </form>
  );

  return frame(
    <>
      <Filters filters={filters} companies={companies} team={team} />

      <div className="flex flex-wrap items-center gap-2">
        {QUICK.map((q) => (
          <Link key={q.key} href={`/team/audit?${new URLSearchParams({ ...filterParams, action: q.action })}`}
            aria-current={filters.action === q.action ? "true" : undefined}
            className={`rounded-full border px-3 py-1.5 text-sm ${
              filters.action === q.action ? "border-amber/60 text-amber" : "border-hair text-ink-2 hover:text-ink"}`}>
            {t(`quick.${q.key}`)}
          </Link>
        ))}
      </div>

      <section aria-label={t("listLabel")} className="rounded-2xl border border-hair bg-surface">
        <div className="hidden grid-cols-[10rem_14rem_1fr_12rem] gap-4 border-b border-hair px-5 py-3 font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3 lg:grid">
          <span>{t("col.when")}</span>
          <span>{t("col.who")}</span>
          <span>{t("col.what")}</span>
          <span>{t("col.ip")}</span>
        </div>
        {rows.length === 0 && <p className="px-5 py-8 text-ink-3">{t("empty")}</p>}
        <ul className="divide-y divide-hair">
          {rows.map((row) => (
            <li key={row.id}><Entry row={row} names={names} /></li>
          ))}
        </ul>
      </section>

      <nav aria-label={t("pagesLabel")} className="flex items-center justify-between text-sm">
        {cursor ? <Link href={link({})} className="text-ice hover:underline">{t("newest")}</Link> : <span />}
        {more && last && (
          <Link href={link({ cursor: encodeCursor({ at: last.at, id: last.id }) })} className="text-ice hover:underline">
            {t("older")}
          </Link>
        )}
      </nav>
    </>,
    exportForm,
  );
}

// The filter bar: a plain form that reloads the page with the choices in
// the address (so a filtered view can be bookmarked or shared).
async function Filters({ filters, companies, team }: {
  filters: AuditFilters;
  companies: { id: string; name: string }[];
  team: { email: string; full_name: string }[];
}) {
  const t = await getTranslations("audit.filters");
  return (
    <form method="get" action="/team/audit"
      className="grid gap-3 rounded-2xl border border-hair bg-surface p-4 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_10rem_10rem_auto]">
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("person")}
        <input name="person" defaultValue={filters.person ?? ""} list="audit-people" maxLength={200}
          placeholder={t("personPlaceholder")} className={inputClass} />
        <datalist id="audit-people">
          {team.map((p) => <option key={p.email} value={p.email}>{p.full_name}</option>)}
        </datalist>
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("company")}
        <select name="org" defaultValue={filters.org ?? ""} className={inputClass}>
          <option value="">{t("anyCompany")}</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("action")}
        <input name="action" defaultValue={filters.action ?? ""} list="audit-actions" maxLength={100}
          placeholder={t("actionPlaceholder")} className={inputClass} />
        <datalist id="audit-actions">
          {ACTION_SUGGESTIONS.map((a) => <option key={a} value={a} />)}
        </datalist>
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("from")}
        <DateField name="from" defaultValue={filters.from ?? ""} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("to")}
        <DateField name="to" defaultValue={filters.to ?? ""} className={inputClass} />
      </label>
      <div className="flex items-end gap-3">
        <button type="submit" className="rounded-xl bg-blue px-4 py-3 font-medium text-white hover:opacity-90">{t("apply")}</button>
        <Link href="/team/audit" className="py-3 text-sm text-ink-3 hover:text-ink">{t("clear")}</Link>
      </div>
    </form>
  );
}

// One entry: a summary line that opens (a <details> element, no
// JavaScript needed) to show the target, device, address and changed columns.
async function Entry({ row, names }: { row: AuditRow; names: Awaited<ReturnType<typeof lookupNames>> }) {
  const t = await getTranslations("audit");
  const format = await getFormatter();
  const when = format.dateTime(new Date(row.at), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const full = format.dateTime(new Date(row.at), { dateStyle: "full", timeStyle: "long" });
  const who = (row.actor_id && names.staff.get(row.actor_id)) || row.actor_email || t("system");
  const role = row.actor_role ?? "server";
  const company = row.org_id ? names.orgs.get(row.org_id) ?? t("unknownCompany") : null;
  const actionLabel = t.has(`actions.${row.action}`) ? t(`actions.${row.action}`) : row.action;
  const source = ipSourceKey(row.ip_source);
  const lines = detailLines(row.details);

  return (
    <details className="group">
      <summary className="grid cursor-pointer list-none gap-x-4 gap-y-1 px-5 py-3 hover:bg-surface-2 lg:grid-cols-[10rem_14rem_1fr_12rem] [&::-webkit-details-marker]:hidden">
        <time dateTime={row.at} className="font-mono text-xs text-ink-3 lg:pt-1">{when}</time>
        <span className="min-w-0">
          <span className="block truncate font-medium">{who}</span>
          <span className="block text-xs text-ink-3">{t.has(`roles.${role}`) ? t(`roles.${role}`) : role}</span>
        </span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full border px-2 py-0.5 font-mono text-xs ${
              row.action.startsWith("view_as") || row.action.startsWith("vault") ? "border-amber/50 text-amber" : "border-hair text-ink-2"}`}>
              {actionLabel}
            </span>
            {company && <span className="text-sm text-ink-2">{company}</span>}
          </span>
          <span className="mt-1 block truncate text-sm text-ink-2">{row.summary}</span>
        </span>
        <span className="min-w-0 text-xs">
          <span className="block font-mono text-ink-2">{row.ip ?? t("noIp")}</span>
          <span className="block text-ink-3">{t(`ipSource.${source}`)}</span>
        </span>
      </summary>

      <div className="grid gap-6 border-t border-hair bg-surface-2 px-5 py-4 text-sm lg:grid-cols-[22rem_1fr]">
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2">
          <dt className="text-ink-3">{t("detail.when")}</dt><dd>{full}</dd>
          <dt className="text-ink-3">{t("detail.who")}</dt><dd className="break-all">{who}{row.actor_email && who !== row.actor_email ? ` (${row.actor_email})` : ""}</dd>
          <dt className="text-ink-3">{t("detail.action")}</dt><dd className="font-mono">{row.action}</dd>
          <dt className="text-ink-3">{t("detail.target")}</dt>
          <dd className="break-all font-mono text-xs">{row.target_table ? `${row.target_table} ${row.target_id ?? ""}` : t("none")}</dd>
          <dt className="text-ink-3">{t("detail.ip")}</dt>
          <dd>{row.ip ?? t("noIp")}<span className="block text-xs text-ink-3">{t(`ipSourceLong.${source}`)}</span></dd>
          <dt className="text-ink-3">{t("detail.device")}</dt><dd className="break-words text-xs">{row.user_agent ?? t("none")}</dd>
          <dt className="text-ink-3">{t("detail.entry")}</dt><dd className="font-mono text-xs">{t("detail.locked", { id: row.id })}</dd>
        </dl>
        <div className="min-w-0">
          <h3 className="mb-2 font-medium">{t("detail.changes")}</h3>
          {lines.length === 0 ? (
            <p className="text-ink-3">{t("detail.noChanges")}</p>
          ) : (
            <table className="w-full table-fixed text-left text-xs">
              <thead className="text-ink-3">
                <tr><th className="w-1/4 pb-1 font-normal">{t("detail.column")}</th><th className="pb-1 font-normal">{t("detail.before")}</th><th className="pb-1 font-normal">{t("detail.after")}</th></tr>
              </thead>
              <tbody className="font-mono">
                {lines.map((l) => (
                  <tr key={l.name} className="border-t border-hair align-top">
                    <td className="py-1 pr-2 break-all">{l.name}</td>
                    <td className="py-1 pr-2 break-all text-ink-2">{l.before ?? t("detail.blank")}</td>
                    <td className="py-1 break-all">{l.after ?? t("detail.blank")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </details>
  );
}
