// An export of one company's data (Build spec, "Data retention" >
// "Export"; permission data.export: the company's Owner for their own
// company, admins and superadmins).
//
// What it holds: the company, its projects with milestones and updates,
// approvals with every version, comment and decision, conversations (the
// client-visible messages only), the list of files (names, sizes, types,
// dates), automations with their run logs, value reports, and the records:
// quotes, signed agreements with their text, invoices, payments, credits
// and care plans.
// What it never holds: saved logins (vault), the team's internal notes,
// CRM rows, session briefs, or anything from another company.
//
// The file is one JSON document in the private "org-exports" bucket at
// "<org id>/<export id>.json". The file bytes themselves stay in Files,
// where the person can download each one; the export lists them. A
// download uses a 60-second link (src/app/api/exports/[id]/route.ts), and
// the retention job deletes the file after 7 days.
import "server-only";

// Reads one page of a company's rows (from and to count from 0, both included).
export type ReadPage = (table: string, orgId: string, from: number, to: number) => Promise<Record<string, unknown>[]>;

// The tables in the export and, for some, the columns or rows left out.
// Every table here has an org_id column, which is what keeps another
// company's rows out.
const TABLES: { table: string; omit?: string[]; keep?: (row: Record<string, unknown>) => boolean }[] = [
  { table: "projects" },
  { table: "project_milestones" },
  { table: "project_updates" },
  { table: "approval_items" },
  { table: "approval_versions" },
  { table: "approval_comments" },
  { table: "approval_decisions" },
  { table: "threads", omit: ["assignee_id"] },
  // The team's internal notes are never in an export, nor the assistant's sources.
  { table: "messages", omit: ["ai_sources"], keep: (row) => row.is_internal_note !== true },
  // Where a file sits in storage is our business; its name, size and date are theirs.
  { table: "files", omit: ["storage_path", "uploaded_by"] },
  { table: "automations" },
  { table: "automation_runs" },
  { table: "value_reports" },
  // Only quotes the team has sent: a draft (or an AI draft) is not the
  // client's yet, the same rule the "quotes: read" policy keeps. Their lines
  // are filtered to the sent quotes below, in buildExportDocument.
  { table: "quotes", keep: (row) => row.sent_at != null },
  { table: "quote_items" },
  { table: "contracts" },
  { table: "invoices" },
  { table: "invoice_items" },
  { table: "payments" },
  { table: "credits" },
  { table: "subscriptions" },
];

// Rows per read (Supabase answers at most 1,000 at a time).
const PAGE = 1000;

// Every row of one table for the company, page by page.
async function readAll(read: ReadPage, table: string, orgId: string) {
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    const page = await read(table, orgId, from, from + PAGE - 1);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

// Builds the export document. company: the organizations row's public part.
export async function buildExportDocument(read: ReadPage, orgId: string, company: { name: string; status: string }, now: Date) {
  const data: Record<string, Record<string, unknown>[]> = {};
  for (const { table, omit = [], keep } of TABLES) {
    const rows = await readAll(read, table, orgId);
    data[table] = rows.filter((row) => !keep || keep(row)).map((row) => {
      const copy = { ...row };
      for (const column of omit) delete copy[column];
      return copy;
    });
  }
  // A quote's lines go with it: keep only the lines of quotes kept above
  // (quotes come before quote_items in TABLES, so they are read by now).
  const sentQuoteIds = new Set((data.quotes ?? []).map((row) => row.id));
  data.quote_items = (data.quote_items ?? []).filter((row) => sentQuoteIds.has(row.quote_id));
  return { format: "miodio-company-export", version: 1, created_at: now.toISOString(), company, data };
}

// The Supabase calls saving an export needs (the secret-key client fits).
type Answer = PromiseLike<{ data: unknown; error: { message: string } | null }>;
type QueryChain = {
  eq: (column: string, value: unknown) => QueryChain;
  range: (from: number, to: number) => Answer;
  maybeSingle: () => Answer;
};
export type ExportDb = {
  from: (table: string) => {
    select: (columns: string) => QueryChain;
    update: (row: Record<string, unknown>) => { eq: (column: string, value: unknown) => Answer };
  };
  storage: { from: (bucket: string) => { upload: (path: string, body: Blob, options: Record<string, unknown>) => Answer } };
};

// Builds and stores an export started with public.data_export_start, and
// marks it ready (or failed). Returns true when it is ready.
export async function saveExport(db: ExportDb, exportId: string, orgId: string, now = new Date()): Promise<boolean> {
  try {
    const { data: org, error } = await db.from("organizations").select("name, status").eq("id", orgId).maybeSingle();
    if (error || !org) throw new Error("organization");
    const read: ReadPage = async (table, id, from, to) => {
      const { data, error: readError } = await db.from(table).select("*").eq("org_id", id).range(from, to);
      if (readError) throw new Error(`read ${table}`);
      return (data ?? []) as Record<string, unknown>[];
    };
    const document = await buildExportDocument(read, orgId, org as { name: string; status: string }, now);
    const body = JSON.stringify(document, null, 2);
    const path = `${orgId}/${exportId}.json`;
    const { error: uploadError } = await db.storage.from("org-exports")
      .upload(path, new Blob([body], { type: "application/json" }), { contentType: "application/json", upsert: true });
    if (uploadError) throw new Error("upload");
    await db.from("data_exports").update({
      status: "ready", storage_path: path, size_bytes: Buffer.byteLength(body), ready_at: now.toISOString(),
    }).eq("id", exportId);
    return true;
  } catch (error) {
    console.error("export failed", (error as Error).message);
    await db.from("data_exports").update({ status: "failed" }).eq("id", exportId);
    return false;
  }
}
