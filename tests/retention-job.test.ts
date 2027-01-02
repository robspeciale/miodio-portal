// Unit tests for the data-retention run (src/lib/retention/job.ts), the
// company export (src/lib/retention/export.ts) and the cron door
// (GET /api/jobs/retention). The database is a pretend one that answers
// each function by name; storage, Stripe, Supabase Auth and notify() are
// recorded fakes. The database's own rules are tested in
// tests/db/retention.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { runMock } = vi.hoisted(() => ({ runMock: vi.fn() }));

import { chunks, runRetention, type RetentionDb, type RetentionDeps } from "../src/lib/retention/job";
import { buildExportDocument } from "../src/lib/retention/export";
import { parseDays, readRetentionNotices } from "../src/lib/retention/notices";

type Rpc = (args?: Record<string, unknown>) => unknown;

// A pretend database: rpc answers from `rpcs`; the runs table and the
// settings row are kept in memory.
function fakeDb(rpcs: Record<string, Rpc>, opts: { paused?: boolean; previous?: string[] } = {}) {
  const calls: { fn: string; args?: Record<string, unknown> }[] = [];
  const runs: Record<string, unknown>[] = [];
  const db: RetentionDb = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      const handler = rpcs[fn];
      return Promise.resolve(handler ? { data: handler(args), error: null } : { data: null, error: { message: "no fn", code: "42883" } });
    },
    from: (table) => ({
      select: () => ({
        eq: () => ({ maybeSingle: () => Promise.resolve({ data: { value: { paused: !!opts.paused, batch_size: 2 } }, error: null }) }),
        order: () => ({ limit: () => Promise.resolve({
          data: [runs.at(-1)?.status ?? "running", ...(opts.previous ?? [])].map((status) => ({ status })), error: null }) }),
      }),
      insert: (row) => ({ select: () => ({ single: () => {
        runs.push({ ...row, table });
        return Promise.resolve({ data: { id: "run-1" }, error: null });
      } }) }),
      update: (row) => ({ eq: () => {
        Object.assign(runs[runs.length - 1], row);
        return Promise.resolve({ data: null, error: null });
      } }),
    }),
  };
  return { db, calls, runs };
}

function fakeDeps(db: RetentionDb, overrides: Partial<RetentionDeps> = {}) {
  const removed: { bucket: string; paths: string[] }[] = [];
  const detached: string[] = [];
  const deletedUsers: string[] = [];
  const alerts: { userId: string; kind: string; title: string }[] = [];
  const deps: RetentionDeps = {
    db,
    removeFiles: async (bucket, paths) => void removed.push({ bucket, paths }),
    detachPaymentMethod: async (id) => void detached.push(id),
    deleteUser: async (id) => void deletedUsers.push(id),
    notify: async (userId, kind, payload) => void alerts.push({ userId, kind, title: payload.title }),
    now: () => new Date("2026-12-15T10:00:00Z"),
    ...overrides,
  };
  return { deps, removed, detached, deletedUsers, alerts };
}

const notice = (action: string, extra: Record<string, unknown> = {}) => ({
  notice_id: "n1", org_id: "org-1", org_name: "Acme", class: "project_data", due_at: "2027-01-10T00:00:00Z",
  delete_after: "2027-01-14T00:00:00Z", action, user_ids: [], ...extra,
});

describe("runRetention", () => {
  it("warns each Owner once with a security alert, then marks the warning sent", async () => {
    const { db, calls, runs } = fakeDb({
      retention_due: () => [notice("notice")],
      retention_notice_recipients: () => [{ user_id: "owner-1" }, { user_id: "owner-2" }],
      retention_notice_sent: () => null,
      retention_purge: () => ({ deleted: true, counts: {}, more: false }),
      data_exports_to_expire: () => [],
    });
    const { deps, alerts } = fakeDeps(db);
    const summary = await runRetention(deps, { trigger: "cron" });
    expect(alerts.map((a) => [a.userId, a.kind])).toEqual([["owner-1", "security"], ["owner-2", "security"]]);
    expect(alerts[0].title).toBe("Your project data will be deleted on January 14, 2027");
    expect(calls.filter((c) => c.fn === "retention_notice_sent")).toEqual([{ fn: "retention_notice_sent", args: { p_notice: "n1" } }]);
    expect(summary).toMatchObject({ status: "ok", notices: 1 });
    expect(runs[0]).toMatchObject({ trigger: "cron", status: "ok", notices: 1 });
  });

  it("tells a company about all the logins that go on one day in one email", async () => {
    const login = (id: string, extra = {}) => notice("notice", { notice_id: id, class: "saved_logins", ...extra });
    const { db, calls } = fakeDb({
      // Two logins on January 14, one a day later, and one of another company.
      retention_due: () => [login("n1"), login("n2", { delete_after: "2027-01-14T09:30:00Z" }),
        login("n3", { delete_after: "2027-01-15T00:00:00Z" }), login("n4", { org_id: "org-2" })],
      retention_notice_recipients: () => [{ user_id: "owner-1" }],
      retention_notice_sent: () => null,
      retention_purge: () => ({ deleted: true, counts: {}, more: false }),
      data_exports_to_expire: () => [],
    });
    const { deps, alerts } = fakeDeps(db);
    const summary = await runRetention(deps, { trigger: "cron" });
    expect(alerts.map((a) => a.title)).toEqual(["January 14, 2027", "January 15, 2027", "January 14, 2027"]
      .map((day) => `Saved logins will be deleted on ${day}`));
    // Every login's own warning is marked sent.
    expect(calls.filter((c) => c.fn === "retention_notice_sent").map((c) => c.args?.p_notice)).toEqual(["n1", "n2", "n3", "n4"]);
    expect(summary).toMatchObject({ status: "ok", notices: 3 });
  });

  it("deletes in order: files (1,000 a call), cards, rows in batches, then accounts", async () => {
    const order: string[] = [];
    const paths = Array.from({ length: 1500 }, (_, i) => ({ bucket: "org-files", path: `org-1/f${i}`, stripe_payment_method_id: null }));
    let deleteCalls = 0;
    const { db, calls } = fakeDb({
      retention_due: () => [notice("delete")],
      retention_assets: () => [...paths, { bucket: null, path: null, stripe_payment_method_id: "pm_1" }],
      retention_delete: () => {
        order.push("rows");
        deleteCalls++;
        return deleteCalls < 3 ? { deleted: true, done: false } : { deleted: true, done: true, counts: { messages: 4, files: 1500 }, user_ids: ["u1", "u2"] };
      },
      retention_users_removed: () => null,
      retention_purge: () => ({ deleted: true, counts: { audit_log: 2 }, more: false }),
      data_exports_to_expire: () => [{ id: "e1", storage_path: "org-1/e1.json" }],
      data_exports_expired: () => null,
    });
    const { deps, removed, detached, deletedUsers } = fakeDeps(db, {
      removeFiles: async (bucket, p) => { order.push(`files:${bucket}:${p.length}`); },
      detachPaymentMethod: async (id) => { order.push(`detach:${id}`); },
      deleteUser: async (id) => { order.push(`user:${id}`); },
    });
    const summary = await runRetention(deps, { trigger: "manual", startedBy: "super-1" });
    expect(order).toEqual(["files:org-files:1000", "files:org-files:500", "detach:pm_1", "rows", "rows", "rows",
      "user:u1", "user:u2", "files:org-exports:1"]);
    expect(calls.find((c) => c.fn === "retention_delete")?.args).toEqual({ p_org: "org-1", p_class: "project_data", p_batch: 2 });
    expect(calls.find((c) => c.fn === "retention_users_removed")?.args).toEqual({ p_notice: "n1", p_user_ids: ["u1", "u2"] });
    expect(summary.counts).toMatchObject({ messages: 4, files: 1500, audit_log: 2, accounts: 2, data_exports: 1, "storage:org-files": 1500 });
    expect(summary.status).toBe("ok");
    expect([removed, detached, deletedUsers]).toEqual([[], [], []]);   // the overrides recorded instead
  });

  it("while paused: warnings still go out, nothing is deleted", async () => {
    const { db, calls, runs } = fakeDb({
      retention_due: () => [notice("notice", { notice_id: "n2" }), notice("delete")],
      retention_notice_recipients: () => [{ user_id: "owner-1" }],
      retention_notice_sent: () => null,
    }, { paused: true });
    const { deps, alerts } = fakeDeps(db);
    const summary = await runRetention(deps, { trigger: "cron" });
    expect(alerts).toHaveLength(1);
    expect(calls.map((c) => c.fn)).not.toContain("retention_delete");
    expect(calls.map((c) => c.fn)).not.toContain("retention_purge");
    expect(summary.status).toBe("paused");
    expect(runs[0].status).toBe("paused");
  });

  it("a refused deletion, a failed account or a missing Stripe key is recorded, and the run goes on", async () => {
    const { db, runs } = fakeDb({
      retention_due: () => [notice("delete"), notice("users", { notice_id: "n3", user_ids: ["u9"] })],
      retention_assets: () => [{ bucket: null, path: null, stripe_payment_method_id: "pm_1" }],
      retention_delete: () => ({ deleted: false, reason: "hold" }),
      retention_purge: () => ({ deleted: true, counts: {}, more: false }),
      data_exports_to_expire: () => [],
      retention_alert_recipients: () => [{ user_id: "super-1" }],
    });
    const { deps } = fakeDeps(db, {
      detachPaymentMethod: null,
      deleteUser: async () => { throw Object.assign(new Error("x"), { code: "unexpected_failure" }); },
    });
    const summary = await runRetention(deps, { trigger: "cron" });
    expect(summary.errors).toEqual([
      { step: "detach", code: "stripe_not_configured" },
      { step: "delete", code: "hold" },
      { step: "user", code: "unexpected_failure" },
    ]);
    expect(summary.status).toBe("failed");
    expect(runs[0]).toMatchObject({ status: "failed" });
  });

  it("the third failed run in a row alerts the superadmins, once", async () => {
    const failing = { retention_due: () => { throw new Error("boom"); }, retention_alert_recipients: () => [{ user_id: "super-1" }] };
    // The pretend db answers rpc errors for unknown functions: retention_due fails.
    const third = fakeDb({ retention_alert_recipients: failing.retention_alert_recipients }, { previous: ["failed", "failed", "ok"] });
    const a = fakeDeps(third.db);
    await runRetention(a.deps, { trigger: "cron" });
    expect(a.alerts.map((x) => x.title)).toEqual(["Data retention failed three nights in a row"]);
    const fourth = fakeDb({ retention_alert_recipients: failing.retention_alert_recipients }, { previous: ["failed", "failed", "failed"] });
    const b = fakeDeps(fourth.db);
    await runRetention(b.deps, { trigger: "cron" });
    expect(b.alerts).toEqual([]);
  });

  it("on the 1st of the month, the superadmins get the list of records coming up", async () => {
    const { db } = fakeDb({
      retention_due: () => [],
      retention_purge: () => ({ deleted: true, counts: {}, more: false }),
      data_exports_to_expire: () => [],
      retention_upcoming_records: () => [{ org_id: "o1" }, { org_id: "o2" }],
      retention_alert_recipients: () => [{ user_id: "super-1" }, { user_id: "super-2" }],
    });
    const { deps, alerts } = fakeDeps(db, { now: () => new Date("2027-01-01T10:00:00Z") });
    await runRetention(deps, { trigger: "cron" });
    expect(alerts.map((a) => a.userId)).toEqual(["super-1", "super-2"]);
    expect(alerts[0].title).toBe("2 companies' records are due for deletion this month");
  });

  it("splits lists for the storage API", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("the company export", () => {
  it("holds the company's own rows, never internal notes or where files are stored, and reads page by page", async () => {
    const pages: string[] = [];
    const read = async (table: string, orgId: string, from: number, to: number) => {
      pages.push(`${table}:${from}-${to}`);
      expect(orgId).toBe("org-1");
      if (table === "messages") return [{ id: "m1", body: "Hi", is_internal_note: false, ai_sources: ["x"] }, { id: "m2", body: "secret note", is_internal_note: true }];
      if (table === "files") return [{ id: "f1", name: "a.pdf", storage_path: "org-1/x/a.pdf", uploaded_by: "u1" }];
      if (table === "automation_runs") return from === 0 ? Array.from({ length: 1000 }, (_, i) => ({ id: i })) : [{ id: 1000 }];
      return [];
    };
    const doc = await buildExportDocument(read, "org-1", { name: "Acme", status: "past" }, new Date("2026-12-15T00:00:00Z"));
    expect(doc.data.messages).toEqual([{ id: "m1", body: "Hi", is_internal_note: false }]);
    expect(doc.data.files).toEqual([{ id: "f1", name: "a.pdf" }]);
    expect(doc.data.automation_runs).toHaveLength(1001);
    expect(pages).toContain("automation_runs:1000-1999");
    // Never read: the vault, CRM rows, session briefs.
    expect(pages.some((p) => /vault|deals|crm|brief|intake/.test(p))).toBe(false);
    expect(doc).toMatchObject({ format: "miodio-company-export", version: 1, company: { name: "Acme" } });
  });

  it("holds only quotes the team has sent, with only their lines", async () => {
    // q1 was sent; q2 is a draft (or an AI draft) the client never saw.
    const read = async (table: string) => {
      if (table === "quotes") return [{ id: "q1", sent_at: "2026-12-01T00:00:00Z" }, { id: "q2", sent_at: null }];
      if (table === "quote_items") return [{ id: "i1", quote_id: "q1" }, { id: "i2", quote_id: "q2" }];
      return [];
    };
    const doc = await buildExportDocument(read, "org-1", { name: "Acme", status: "active" }, new Date());
    expect(doc.data.quotes.map((row) => row.id)).toEqual(["q1"]);
    expect(doc.data.quote_items.map((row) => row.id)).toEqual(["i1"]);
  });
});

describe("screen helpers", () => {
  it("reads only known message keys and whole-day periods", () => {
    expect(readRetentionNotices({ ok: "holdSet", error: "<script>" })).toEqual({ ok: "holdSet", error: undefined });
    expect(parseDays("730")).toBe(730);
    expect(parseDays("0")).toBeNull();
    expect(parseDays("1.5")).toBeNull();
    expect(parseDays("99999")).toBeNull();
  });
});

describe("GET /api/jobs/retention", () => {
  const SECRET = "a-long-random-cron-secret-123";
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    runMock.mockReset();
    runMock.mockResolvedValue({ runId: "r1", status: "ok", notices: 2, counts: { messages: 3 }, errors: [] });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("runs only for Vercel Cron's secret", async () => {
    vi.doMock("../src/lib/retention/deps", () => ({ retentionDeps: () => ({ fake: true }) }));
    vi.doMock("../src/lib/retention/job", () => ({ runRetention: runMock }));
    const { GET } = await import("../src/app/api/jobs/retention/route");
    const req = (auth?: string) => new Request("https://app.example.test/api/jobs/retention", { headers: auth ? { authorization: auth } : {} });
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer wrong"))).status).toBe(401);
    expect(runMock).not.toHaveBeenCalled();
    const ok = await GET(req(`Bearer ${SECRET}`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, status: "ok", notices: 2, counts: { messages: 3 } });
    expect(runMock).toHaveBeenCalledWith({ fake: true }, { trigger: "cron" });
  });
});
