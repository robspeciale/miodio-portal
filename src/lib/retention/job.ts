// The daily data-retention run (Build spec, "Data retention" > "How a
// deletion runs"). Called by the cron route (src/app/api/jobs/retention)
// once a day, and by a superadmin's "Run now" button.
//
// The database decides everything about dates and rules (migration
// 20261213104000_data_retention.sql); this file does what only the server
// can do, in this order:
//   1. Warnings: ask public.retention_due what is coming up; email and
//      alert each company's Owners 30 days ahead (a "security" alert, which
//      nobody can switch off), then mark the warning sent.
//   2. Deletions due today: first the files (Storage API, at most 1,000
//      paths per call) and the saved cards (detached in Stripe), then the
//      rows (public.retention_delete, in batches), then the accounts
//      (Supabase Auth). Files go before accounts: Supabase refuses to
//      delete a user who still owns a stored file.
//   3. Rows that belong to no company (public.retention_purge, in batches)
//      and export files past their 7 days.
//   4. On the 1st of the month: the superadmins' list of records coming up.
//   5. One row in retention_runs with the counts per table and the errors
//      (short codes only, never data). Three failed runs in a row alert the
//      superadmins.
// Every step is safe to run twice: a run that stops halfway is finished by
// the next one. While deletion is paused, warnings still go out.
//
// Everything outside is passed in (RetentionDeps), so the tests can run the
// whole thing with pretend services (tests/retention-job.test.ts).
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { Kind } from "../notifications/routing";
import type { Payload } from "../notifications/notify";

const t = createTranslator({ locale: "en", messages, namespace: "retention.alerts" });

// The Supabase calls this file makes (the secret-key client fits).
type DbError = { message: string; code?: string } | null;
type DbAnswer = PromiseLike<{ data: unknown; error: DbError }>;
export type RetentionDb = {
  rpc: (fn: string, args?: Record<string, unknown>) => DbAnswer;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => { maybeSingle: () => DbAnswer };
      order: (column: string, options: { ascending: boolean }) => { limit: (n: number) => DbAnswer };
    };
    insert: (row: Record<string, unknown>) => { select: (columns: string) => { single: () => DbAnswer } };
    update: (row: Record<string, unknown>) => { eq: (column: string, value: unknown) => DbAnswer };
  };
};

export type RetentionDeps = {
  db: RetentionDb;
  // Removes stored files (one call, at most 1,000 paths).
  removeFiles: (bucket: string, paths: string[]) => Promise<void>;
  // Detaches a saved card or bank account in Stripe; null when Stripe is
  // not set up on this server (nothing to detach then is recorded).
  detachPaymentMethod: ((id: string) => Promise<void>) | null;
  // Deletes a person's account in Supabase Auth.
  deleteUser: (userId: string) => Promise<void>;
  notify: (userId: string, kind: Kind, payload: Payload) => Promise<unknown>;
  now: () => Date;
};

export type RunOptions = { trigger: "cron" | "manual"; startedBy?: string | null };
export type RunSummary = { runId: string | null; status: "ok" | "failed" | "paused"; notices: number;
  counts: Record<string, number>; errors: { step: string; code: string }[] };

type DueRow = { notice_id: string; org_id: string; org_name: string | null; class: string;
  due_at: string; delete_after: string; action: "notice" | "delete" | "users"; user_ids: string[] | null };

// Most rows one company's deletion takes in one call, and how many calls a
// run spends on one company (or on the purge) before leaving the rest to
// tomorrow's run.
const MAX_CALLS = 200;
const STORAGE_CHUNK = 1000;

// A short, safe code for the run's error list.
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? code : "error";
}

// Adds one set of counts to the running totals.
function addCounts(total: Record<string, number>, more: unknown) {
  if (!more || typeof more !== "object") return;
  for (const [table, n] of Object.entries(more as Record<string, unknown>)) {
    if (typeof n === "number" && n > 0) total[table] = (total[table] ?? 0) + n;
  }
}

// Calls a database function; throws { code } on an error.
async function call<T>(db: RetentionDb, fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw Object.assign(new Error(fn), { code: error.code ?? "db_error" });
  return data as T;
}

// Splits a list into pieces of at most `size`.
export function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// The warnings to send, in groups. Every saved login has its own warning
// row; those of one company that go on the same day are told in one email.
// Every other warning is a group of one.
export function groupNotices<T extends { notice_id: string; org_id: string; class: string; delete_after: string }>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.class === "saved_logins" ? `${row.org_id} ${new Date(row.delete_after).toISOString().slice(0, 10)}` : row.notice_id;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

// The warning to a company's Owners: what goes, when, and where to get the
// export. Records and the audit trail have no client left to tell.
// `rows` is one group from groupNotices: same company, kind and day.
async function sendNotice(deps: RetentionDeps, rows: DueRow[]): Promise<void> {
  const row = rows[0];
  const owners = await call<{ user_id: string }[]>(deps.db, "retention_notice_recipients", { p_org: row.org_id });
  const day = new Date(row.delete_after).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  // Leads hold no export right (data.export is a client Owner's), so their
  // warning links home, where a sign-in keeps the account.
  const key = row.class === "saved_logins" ? "savedLogins" : row.class === "lead_data" ? "leadData" : "projectData";
  for (const { user_id } of owners ?? []) {
    // Saved logins cannot be read back, so there is nothing to export: no link.
    await deps.notify(user_id, "security", {
      title: t(`${key}.title`, { date: day }), body: t(`${key}.body`, { date: day }),
      link: key === "projectData" ? "/files#export" : key === "leadData" ? "/home" : "/files", orgId: row.org_id,
    });
  }
  for (const { notice_id } of rows) await call(deps.db, "retention_notice_sent", { p_notice: notice_id });
}

// One company's deletion: files, cards, rows (in batches), then accounts.
async function deleteOne(deps: RetentionDeps, row: DueRow, batch: number, summary: RunSummary) {
  const assets = await call<{ bucket: string | null; path: string | null; stripe_payment_method_id: string | null }[]>(
    deps.db, "retention_assets", { p_org: row.org_id, p_class: row.class });
  // 1. Files, per bucket, 1,000 paths a call.
  const byBucket = new Map<string, string[]>();
  for (const a of assets ?? []) {
    if (a.bucket && a.path) byBucket.set(a.bucket, [...(byBucket.get(a.bucket) ?? []), a.path]);
  }
  for (const [bucket, paths] of byBucket) {
    for (const part of chunks(paths, STORAGE_CHUNK)) await deps.removeFiles(bucket, part);
    summary.counts[`storage:${bucket}`] = (summary.counts[`storage:${bucket}`] ?? 0) + paths.length;
  }
  // 2. Saved cards and bank accounts, detached in Stripe.
  for (const a of assets ?? []) {
    if (!a.stripe_payment_method_id) continue;
    if (!deps.detachPaymentMethod) {
      summary.errors.push({ step: "detach", code: "stripe_not_configured" });
      continue;
    }
    await deps.detachPaymentMethod(a.stripe_payment_method_id);
  }
  // 3. Rows, in batches, until the database says done.
  for (let i = 0; i < MAX_CALLS; i++) {
    const result = await call<{ deleted: boolean; done?: boolean; reason?: string; counts?: Record<string, number>; user_ids?: string[] }>(
      deps.db, "retention_delete", { p_org: row.org_id, p_class: row.class, p_batch: batch });
    if (!result.deleted) {
      summary.errors.push({ step: "delete", code: result.reason ?? "refused" });
      return;
    }
    if (result.done) {
      addCounts(summary.counts, result.counts);
      await removeUsers(deps, row.notice_id, result.user_ids ?? [], summary);
      return;
    }
  }
  summary.errors.push({ step: "delete", code: "too_many_batches" });
}

// Deletes the accounts that went with a company and tells the database
// which ones are gone (the rest are tried again tomorrow).
async function removeUsers(deps: RetentionDeps, noticeId: string, userIds: string[], summary: RunSummary) {
  const removed: string[] = [];
  for (const id of userIds) {
    try {
      await deps.deleteUser(id);
      removed.push(id);
    } catch (error) {
      summary.errors.push({ step: "user", code: codeOf(error) });
    }
  }
  if (removed.length) {
    await call(deps.db, "retention_users_removed", { p_notice: noticeId, p_user_ids: removed });
    summary.counts.accounts = (summary.counts.accounts ?? 0) + removed.length;
  }
}

// The superadmins (alerts about the job itself).
const superadmins = async (db: RetentionDb) =>
  ((await call<{ user_id: string }[]>(db, "retention_alert_recipients")) ?? []).map((r) => r.user_id);

// Runs the whole job. Never throws: every failure lands in the run's error
// list, and the run row says "failed".
export async function runRetention(deps: RetentionDeps, options: RunOptions): Promise<RunSummary> {
  const summary: RunSummary = { runId: null, status: "ok", notices: 0, counts: {}, errors: [] };
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (error) {
      summary.errors.push({ step: name, code: codeOf(error) });
    }
  };

  // The run's row, first, so even a crash leaves a trace.
  await step("start", async () => {
    const { data, error } = await deps.db.from("retention_runs")
      .insert({ trigger: options.trigger, started_by: options.startedBy ?? null }).select("id").single();
    if (error) throw Object.assign(new Error("run"), { code: error.code });
    summary.runId = (data as { id: string }).id;
  });

  // Pause switch and batch size (settings row "retention").
  let paused = false;
  let batch = 1000;
  await step("settings", async () => {
    const { data, error } = await deps.db.from("settings").select("value").eq("key", "retention").maybeSingle();
    if (error) throw Object.assign(new Error("settings"), { code: error.code });
    const value = (data as { value?: { paused?: boolean; batch_size?: number } } | null)?.value;
    paused = value?.paused === true;
    if (typeof value?.batch_size === "number" && value.batch_size > 0) batch = value.batch_size;
  });

  // 1 and 2: warnings and company deletions.
  await step("due", async () => {
    const rows = (await call<DueRow[]>(deps.db, "retention_due")) ?? [];
    for (const group of groupNotices(rows.filter((r) => r.action === "notice"))) {
      await step("notice", async () => {
        await sendNotice(deps, group);
        summary.notices++;
      });
    }
    for (const row of rows) {
      if (row.action === "delete" && !paused) {
        await step("delete", () => deleteOne(deps, row, batch, summary));
      } else if (row.action === "users") {
        await step("user", () => removeUsers(deps, row.notice_id, row.user_ids ?? [], summary));
      }
    }
  });

  if (!paused) {
    // 3. Rows that belong to no company, then old export files.
    await step("purge", async () => {
      for (let i = 0; i < MAX_CALLS; i++) {
        const result = await call<{ deleted: boolean; counts?: Record<string, number>; more?: boolean }>(
          deps.db, "retention_purge", { p_batch: batch });
        addCounts(summary.counts, result.counts);
        if (!result.more) break;
      }
    });
    await step("exports", async () => {
      const old = (await call<{ id: string; storage_path: string | null }[]>(deps.db, "data_exports_to_expire")) ?? [];
      const paths = old.map((e) => e.storage_path).filter((p): p is string => !!p);
      for (const part of chunks(paths, STORAGE_CHUNK)) await deps.removeFiles("org-exports", part);
      if (old.length) {
        await call(deps.db, "data_exports_expired", { p_ids: old.map((e) => e.id) });
        summary.counts.data_exports = (summary.counts.data_exports ?? 0) + old.length;
      }
    });
  }

  // 4. The monthly list of records coming up (no client left to warn).
  if (deps.now().getUTCDate() === 1) {
    await step("monthly", async () => {
      const upcoming = (await call<unknown[]>(deps.db, "retention_upcoming_records")) ?? [];
      if (!upcoming.length) return;
      for (const id of await superadmins(deps.db)) {
        await deps.notify(id, "security", {
          title: t("monthly.title", { count: upcoming.length }), body: t("monthly.body"), link: "/team/data-retention",
        });
      }
    });
  }

  // 5. The run's row, finished.
  summary.status = summary.errors.length ? "failed" : paused ? "paused" : "ok";
  if (summary.runId) {
    await deps.db.from("retention_runs").update({
      finished_at: deps.now().toISOString(), status: summary.status, notices: summary.notices,
      counts: summary.counts, errors: summary.errors.slice(0, 50),
    }).eq("id", summary.runId);
  }

  // Three failures in a row: tell the superadmins (once, on the third).
  if (summary.status === "failed") {
    try {
      const { data } = await deps.db.from("retention_runs").select("status").order("started_at", { ascending: false }).limit(4);
      const last = ((data ?? []) as { status: string }[]).map((r) => r.status);
      if (last.slice(0, 3).length === 3 && last.slice(0, 3).every((s) => s === "failed") && last[3] !== "failed") {
        for (const id of await superadmins(deps.db)) {
          await deps.notify(id, "security", { title: t("failing.title"), body: t("failing.body"), link: "/team/data-retention" });
        }
      }
    } catch (error) {
      console.error("retention failure alert", codeOf(error));
    }
  }
  return summary;
}
