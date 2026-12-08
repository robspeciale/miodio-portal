// POST /team/audit/export: the audit entries matching the screen's filters,
// as a CSV file (opens in Excel, Numbers or Google Sheets).
//
// Rules:
//   * Only audit.view holders (admins and superadmins, after two-factor).
//     The database applies the same rule to every row it returns.
//   * Every export is itself recorded in the audit log ("audit.export"),
//     in the exporter's name, with the filters and the row count. If that
//     record cannot be written, no file is given out.
//   * Posted from our own page only: browsers do not send the sign-in cookie
//     on another site's form post (SameSite=Lax), and the Origin check below
//     refuses one anyway.
import { getTranslations } from "next-intl/server";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { type AuditRow, listAuditEntries, lookupNames } from "@/lib/audit/queries";
import { type Cursor, csvLine, ipSourceKey, parseFilters } from "@/lib/audit/filters";

// At most this many entries in one file (a safety limit; narrow the filters
// for more). PostgREST hands out at most 1,000 rows per request.
const MAX_ROWS = 50_000;
const BATCH = 999;

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });

  const { claims } = await getAuth();
  if (!claims || !(await can("audit.view"))) return new Response("Forbidden", { status: 403 });

  // The same filters as the screen (sent by its Export button).
  const form = await request.formData();
  const filters = parseFilters(Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)])));

  // Read page by page, newest first.
  const rows: AuditRow[] = [];
  let cursor: Cursor | null = null;
  for (;;) {
    const page = await listAuditEntries(filters, cursor, BATCH);
    rows.push(...page.rows);
    const last = page.rows.at(-1);
    if (!page.more || !last || rows.length >= MAX_ROWS) break;
    cursor = { at: last.at, id: last.id };
  }
  const limited = rows.slice(0, MAX_ROWS);

  // Record the export first. The person filter is sent as "person_email", a
  // name the database's privacy rule hides ("[redacted]") in the 7-year log.
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_audit_export", {
    p_filters: {
      org: filters.org, person_email: filters.person, action: filters.action, from: filters.from, to: filters.to,
    },
    p_rows: limited.length,
  });
  if (error) return new Response("The export could not be recorded, so it was not made.", { status: 500 });

  // Names for people and companies, in batches the database accepts.
  const staff = new Map<string, string>();
  const orgs = new Map<string, string>();
  for (let i = 0; i < limited.length; i += 200) {
    const names = await lookupNames(limited.slice(i, i + 200));
    names.staff.forEach((v, k) => staff.set(k, v));
    names.orgs.forEach((v, k) => orgs.set(k, v));
  }

  const t = await getTranslations({ locale: "en", namespace: "audit" });
  let csv = "﻿"; // tells Excel the file is UTF-8
  csv += csvLine([
    t("csv.time"), t("csv.person"), t("csv.email"), t("csv.role"), t("csv.company"), t("csv.action"),
    t("csv.summary"), t("csv.target"), t("csv.targetId"), t("csv.ip"), t("csv.ipSource"), t("csv.device"), t("csv.details"),
  ]);
  for (const r of limited) {
    csv += csvLine([
      r.at,
      (r.actor_id && staff.get(r.actor_id)) || "",
      r.actor_email ?? "",
      r.actor_role ?? "",
      r.org_id ? orgs.get(r.org_id) ?? r.org_id : "",
      r.action,
      r.summary,
      r.target_table ?? "",
      r.target_id ?? "",
      r.ip ?? "",
      t(`ipSourceLong.${ipSourceKey(r.ip_source)}`),
      r.user_agent ?? "",
      r.details ?? {},
    ]);
  }

  const day = new Date().toISOString().slice(0, 10); // "2026-12-08"
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="audit-log-${day}.csv"`,
      "cache-control": "no-store",
    },
  });
}
