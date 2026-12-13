// The monthly value report (src/lib/reports): the math (rounding, month
// boundaries, time zones, zero runs), the daily job with a pretend database,
// the sending through notify() with a pretend Resend, the email itself and
// the job's door (GET /api/jobs/value-report). No network.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// Resend is pretend: every email is recorded here, never sent.
const sent = vi.hoisted(() => [] as { to: string; subject: string; html: string; text: string; idempotencyKey?: string }[]);
vi.mock("../src/lib/email/resend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/email/resend")>()),
  sendEmail: vi.fn(async (email: (typeof sent)[number]) => {
    sent.push(email);
    return { status: "sent", id: `re_${sent.length}` };
  }),
}));
// The job's door loads the real database helpers; replace them.
const { runMonthlyReports: fakeRun } = vi.hoisted(() => ({
  runMonthlyReports: vi.fn(async () => ({ due: true, sent: 2, skippedNoRuns: 1, alreadySent: 0, failed: 0 })),
}));
vi.mock("../src/lib/reports/store", () => ({ reportDeps: () => ({ fake: "deps" }) }));

const math = await import("../src/lib/reports/math");
const { runMonthlyReports, resendReport, sendReport, buildReport } = await import("../src/lib/reports/job");
const { notify } = await import("../src/lib/notifications/notify");
const { valueReportEmail, comparisonLine, monthLabel } = await import("../src/lib/email/templates/value-report");
type Deps = import("../src/lib/reports/job").ReportDeps;
type NotifyStore = import("../src/lib/notifications/notify").NotifyStore;
type TotalsRow = import("../src/lib/reports/math").TotalsRow;

const NY = "America/New_York";
const iso = (d: Date) => d.toISOString();

beforeEach(() => {
  sent.length = 0;
});

// ---------------------------------------------------------------------------
// Math
// ---------------------------------------------------------------------------
describe("money and hours", () => {
  it("values minutes at the hourly rate, to the nearest cent", () => {
    expect(math.valueCents(150 * 100, 7500)).toBe(18750);    // 2.5 hours at $75 = $187.50
    expect(math.valueCents(1 * 100, 7500)).toBe(125);         // 1 minute at $75 = $1.25
    expect(math.valueCents(1 * 100, 7501)).toBe(125);         // $1.2501... rounds down
    expect(math.valueCents(1, 3000)).toBe(1);                 // exactly half a cent rounds up
    expect(math.valueCents(1, 2999)).toBe(0);                 // just under half a cent rounds down
    expect(math.valueCents(0, 7500)).toBe(0);
    expect(math.valueCents(12345, 0)).toBe(0);                // a rate of $0 is allowed
  });

  it("stays exact for very large months", () => {
    expect(math.valueCents(1e9, 7500)).toBe(1_250_000_000);    // 10 million minutes at $75
    expect(math.valueCents(6e11, 1_000_000)).toBe(1e14);      // 6e9 minutes = 1e8 hours x 1e6 cents
  });

  it("reads database minutes as whole hundredths, without floating-point dust", () => {
    expect(math.toHundredths("12.34")).toBe(1234);
    expect(math.toHundredths(0.1 + 0.2)).toBe(30);
    expect(math.toHundredths("0")).toBe(0);
    expect(math.toHundredths("not a number")).toBe(0);
    expect(math.toHundredths(-5)).toBe(0);
  });

  it("shows hours with one decimal", () => {
    expect(math.hoursFrom(150 * 100)).toBe(2.5);
    expect(math.hoursFrom(100 * 100)).toBe(1.7);   // 1.666... hours
    expect(math.hoursFrom(0)).toBe(0);
  });

  it("compares with the month before in whole percent, or not at all", () => {
    expect(math.changePercent(12000, 10000)).toBe(20);
    expect(math.changePercent(5000, 10000)).toBe(-50);
    expect(math.changePercent(10000, 0)).toBeNull();
    expect(math.changePercent(1, 3)).toBe(-67);
  });

  it("reads an hourly rate typed on a form", () => {
    expect(math.parseRateDollars("75")).toBe(7500);
    expect(math.parseRateDollars("$82.5")).toBe(8250);
    expect(math.parseRateDollars(" 1,200.00 ")).toBe(120000);
    expect(math.parseRateDollars("0")).toBe(0);
    expect(math.parseRateDollars("10000")).toBe(1_000_000);
    for (const bad of ["10000.01", "-5", "75.123", "abc", "", "1e3"]) expect(math.parseRateDollars(bad)).toBeNull();
  });
});

describe("months and time zones", () => {
  it("a New York month starts at local midnight, across daylight saving", () => {
    // November 2026: starts in summer time (UTC-4), ends in winter time (UTC-5).
    const nov = math.monthRange({ year: 2026, month: 11 }, NY);
    expect(iso(nov.from)).toBe("2026-11-01T04:00:00.000Z");
    expect(iso(nov.to)).toBe("2026-12-01T05:00:00.000Z");
    // March 2026: starts in winter time, ends in summer time.
    const mar = math.monthRange({ year: 2026, month: 3 }, NY);
    expect(iso(mar.from)).toBe("2026-03-01T05:00:00.000Z");
    expect(iso(mar.to)).toBe("2026-04-01T04:00:00.000Z");
  });

  it("December runs into the next year, and other zones work too", () => {
    expect(iso(math.monthRange({ year: 2026, month: 12 }, NY).to)).toBe("2027-01-01T05:00:00.000Z");
    expect(iso(math.monthStart({ year: 2026, month: 11 }, "UTC"))).toBe("2026-11-01T00:00:00.000Z");
    expect(iso(math.monthStart({ year: 2026, month: 11 }, "Asia/Kolkata"))).toBe("2026-10-31T18:30:00.000Z");
  });

  it("the report month is the month before, in the company's zone", () => {
    // 14:00 UTC on December 1 is 9 AM in New York: November's report, due today.
    const morning = new Date("2026-12-01T14:00:00Z");
    expect(math.reportMonthAt(morning, NY)).toEqual({ year: 2026, month: 11 });
    expect(math.isSendDay(morning, NY)).toBe(true);
    // 03:00 UTC on December 1 is still November 30 in New York: not yet.
    const lateNight = new Date("2026-12-01T03:00:00Z");
    expect(math.reportMonthAt(lateNight, NY)).toEqual({ year: 2026, month: 10 });
    expect(math.isSendDay(lateNight, NY)).toBe(false);
    // January 1: December of the year before.
    expect(math.reportMonthAt(new Date("2027-01-01T14:00:00Z"), NY)).toEqual({ year: 2026, month: 12 });
    // The 3rd still catches up; the 4th does not.
    expect(math.isSendDay(new Date("2026-12-03T14:00:00Z"), NY)).toBe(true);
    expect(math.isSendDay(new Date("2026-12-04T14:00:00Z"), NY)).toBe(false);
  });

  it("month keys go to and from the database's form", () => {
    expect(math.monthKey({ year: 2026, month: 3 })).toBe("2026-03-01");
    expect(math.parseMonth("2026-03")).toEqual({ year: 2026, month: 3 });
    expect(math.parseMonth("2026-03-01")).toEqual({ year: 2026, month: 3 });
    for (const bad of ["2026-13", "2026-00", "2026-3", "March", "", null, "2026-03-02"]) expect(math.parseMonth(bad)).toBeNull();
  });
});

describe("one month's numbers", () => {
  const rows: TotalsRow[] = [
    { automation_id: "a1", name: "Invoice bot", runs: "10", tasks_done: "40", minutes_saved: "100.00" },
    { automation_id: "a2", name: "Lead bot", runs: 3, tasks_done: 7, minutes_saved: 0.5 },
  ];

  it("adds up per automation, and the total is the sum of the lines", () => {
    const n = math.monthNumbers(rows, 7500);
    expect(n).toMatchObject({ runs: 13, tasksDone: 47, minutesHundredths: 10050 });
    expect(n.byAutomation.map((a) => a.value_cents)).toEqual([12500, 63]);   // $125.00 and $0.625 -> $0.63
    expect(n.valueCents).toBe(12563);
    expect(n.byAutomation[0]).toEqual({ automation_id: "a1", name: "Invoice bot", runs: 10, tasks_done: 40, minutes_saved: 100, value_cents: 12500 });
  });

  it("zero runs give zeros, not errors", () => {
    expect(math.monthNumbers([], 7500)).toEqual({ runs: 0, tasksDone: 0, minutesHundredths: 0, valueCents: 0, byAutomation: [] });
  });

  it("the saved row values both months at the current rate", () => {
    const row = math.buildReportRow({
      orgId: "org", month: { year: 2026, month: 11 }, timeZone: NY, hourlyRateCents: 6000,
      current: rows, previous: [{ automation_id: "a1", name: "Invoice bot", runs: 1, tasks_done: 4, minutes_saved: 60 }],
      now: new Date("2026-12-01T14:00:00Z"),
    });
    expect(row).toMatchObject({
      org_id: "org", month: "2026-11-01", time_zone: NY, hourly_rate_cents: 6000,
      runs: 13, tasks_done: 47, minutes_saved: 100.5, value_cents: 10000 + 50,
      prev_runs: 1, prev_tasks_done: 4, prev_minutes_saved: 60, prev_value_cents: 6000,
    });
  });
});

// ---------------------------------------------------------------------------
// The job, with a pretend database
// ---------------------------------------------------------------------------

type Run = { org: string; auto: string; name: string; tasks: number; minutes: number; at: string };

// A pretend database: runs in memory, totals worked out like the SQL function.
function fakeDeps(runs: Run[], orgs = [
  { id: "org-a", name: "Client A", hourlyRateCents: 7500, timeZone: null },
  { id: "org-b", name: "Client B", hourlyRateCents: 7500, timeZone: null },
]) {
  const reports = new Map<string, { id: string; sent_at: string | null; send_count: number; last_recipients: number; row: unknown }>();
  const notified: { userId: string; title: string; email: ReturnType<typeof valueReportEmail> }[] = [];
  const deps: Deps = {
    listOrgs: async () => orgs,
    getOrg: async (id) => orgs.find((o) => o.id === id) ?? null,
    totals: async (orgId, from, to) => {
      const inMonth = runs.filter((r) => r.org === orgId && Date.parse(r.at) >= from.getTime() && Date.parse(r.at) < to.getTime());
      const by = new Map<string, TotalsRow>();
      for (const r of inMonth) {
        const t = by.get(r.auto) ?? { automation_id: r.auto, name: r.name, runs: 0, tasks_done: 0, minutes_saved: 0 };
        by.set(r.auto, { ...t, runs: Number(t.runs) + 1, tasks_done: Number(t.tasks_done) + r.tasks, minutes_saved: Number(t.minutes_saved) + r.minutes });
      }
      return [...by.values()];
    },
    findReport: async (orgId, month) => reports.get(`${orgId}/${month}`) ?? null,
    saveReport: async (row) => {
      const key = `${row.org_id}/${row.month}`;
      const r = reports.get(key) ?? { id: `rep-${reports.size + 1}`, sent_at: null, send_count: 0, last_recipients: 0, row };
      r.row = row;
      reports.set(key, r);
      return r;
    },
    claimFirstSend: async (id, at) => {
      const r = [...reports.values()].find((x) => x.id === id)!;
      if (r.sent_at) return false;
      r.sent_at = iso(at);
      r.send_count = 1;
      return true;
    },
    recordResend: async (id, at, count) => {
      const r = [...reports.values()].find((x) => x.id === id)!;
      r.sent_at ??= iso(at);
      r.send_count = count;
    },
    setRecipients: async (id, n) => {
      [...reports.values()].find((x) => x.id === id)!.last_recipients = n;
    },
    recipients: async (orgId) => (orgId === "org-a" ? ["owner-a", "member-a"] : ["owner-b"]),
    notify: async (userId, payload, email) => {
      notified.push({ userId, title: payload.title, email: email(`${userId}@example.test`, "n1") });
      return "n1";
    },
  };
  return { deps, reports, notified };
}

const RUNS: Run[] = [
  // Client A: November (New York time) and October.
  { org: "org-a", auto: "a1", name: "Invoice bot", tasks: 40, minutes: 100, at: "2026-11-15T12:00:00Z" },
  { org: "org-a", auto: "a2", name: "Lead bot", tasks: 6, minutes: 30, at: "2026-11-30T23:00:00Z" },     // Nov 30, 6 PM NY
  { org: "org-a", auto: "a1", name: "Invoice bot", tasks: 20, minutes: 50, at: "2026-11-01T03:30:00Z" },  // Oct 31, 11:30 PM NY
  { org: "org-a", auto: "a1", name: "Invoice bot", tasks: 4, minutes: 10, at: "2026-12-01T05:30:00Z" },   // Dec 1, 12:30 AM NY
  // Client B: nothing in November.
  { org: "org-b", auto: "b1", name: "Other bot", tasks: 4, minutes: 10, at: "2026-10-10T12:00:00Z" },
];
const DEC_1 = new Date("2026-12-01T14:00:00Z");

describe("the daily job", () => {
  it("does nothing on a day that is not a report day", async () => {
    const { deps, reports, notified } = fakeDeps(RUNS);
    expect(await runMonthlyReports(new Date("2026-12-15T14:00:00Z"), deps))
      .toEqual({ due: false, sent: 0, skippedNoRuns: 0, alreadySent: 0, failed: 0 });
    expect(reports.size).toBe(0);
    expect(notified).toEqual([]);
  });

  it("on the 1st: reports last month by New York days, skips a company with no runs", async () => {
    const { deps, reports, notified } = fakeDeps(RUNS);
    expect(await runMonthlyReports(DEC_1, deps)).toEqual({ due: true, sent: 1, skippedNoRuns: 1, alreadySent: 0, failed: 0 });
    // Only client A was saved; client B had no November runs.
    expect([...reports.keys()]).toEqual(["org-a/2026-11-01"]);
    const row = reports.get("org-a/2026-11-01")!.row as ReturnType<typeof math.buildReportRow>;
    // The Oct 31 (NY) run counts in October; the Dec 1 (NY) run in neither.
    expect(row).toMatchObject({ runs: 2, tasks_done: 46, minutes_saved: 130, value_cents: 12500 + 3750 });
    expect(row).toMatchObject({ prev_runs: 1, prev_tasks_done: 20, prev_minutes_saved: 50, prev_value_cents: 6250 });
    // Both of client A's people, each once.
    expect(notified.map((n) => n.userId)).toEqual(["owner-a", "member-a"]);
    expect(notified[0].title).toBe("Your November 2026 value report is ready");
    expect(reports.get("org-a/2026-11-01")).toMatchObject({ send_count: 1, last_recipients: 2 });
  });

  it("is idempotent: a second run that day, or the next day, sends nothing again", async () => {
    const { deps, notified } = fakeDeps(RUNS);
    await runMonthlyReports(DEC_1, deps);
    expect(await runMonthlyReports(DEC_1, deps)).toMatchObject({ sent: 0, alreadySent: 1 });
    expect(await runMonthlyReports(new Date("2026-12-02T14:00:00Z"), deps)).toMatchObject({ sent: 0, alreadySent: 1 });
    expect(notified).toHaveLength(2);
  });

  it("catches up on the 2nd when the 1st's run never happened", async () => {
    const { deps, notified } = fakeDeps(RUNS);
    expect(await runMonthlyReports(new Date("2026-12-02T14:00:00Z"), deps)).toMatchObject({ sent: 1 });
    expect(notified).toHaveLength(2);
  });

  it("a run that loses the race to mark the report sent does not send", async () => {
    const { deps, notified } = fakeDeps(RUNS);
    deps.claimFirstSend = async () => false;
    expect(await runMonthlyReports(DEC_1, deps)).toMatchObject({ sent: 0, alreadySent: 1 });
    expect(notified).toEqual([]);
  });

  it("one company's failure does not stop the others", async () => {
    const both = [...RUNS, { org: "org-b", auto: "b1", name: "Other bot", tasks: 1, minutes: 5, at: "2026-11-10T12:00:00Z" }];
    const { deps, notified } = fakeDeps(both);
    const real = deps.totals;
    deps.totals = async (orgId, from, to) => {
      if (orgId === "org-a") throw new Error("database down");
      return real(orgId, from, to);
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runMonthlyReports(DEC_1, deps)).toMatchObject({ sent: 1, failed: 1 });
    expect(notified.map((n) => n.userId)).toEqual(["owner-b"]);
    // Nothing about the company or its numbers in the log.
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/org-a|database down/);
    errors.mockRestore();
  });

  it("the team's send again recomputes, counts the send, and uses a new email key", async () => {
    const { deps, reports, notified } = fakeDeps(RUNS);
    await runMonthlyReports(DEC_1, deps);
    expect(await resendReport("org-a", { year: 2026, month: 11 }, deps, new Date("2026-12-05T10:00:00Z")))
      .toEqual({ status: "sent", recipients: 2 });
    expect(reports.get("org-a/2026-11-01")).toMatchObject({ send_count: 2 });
    const keys = notified.filter((n) => n.userId === "owner-a").map((n) => n.email.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    // A month with no runs, or an unknown company: nothing sent.
    expect(await resendReport("org-b", { year: 2026, month: 11 }, deps)).toEqual({ status: "no_runs" });
    expect(await resendReport("nope", { year: 2026, month: 11 }, deps)).toEqual({ status: "not_found" });
  });

  it("buildReport uses the company's rate", async () => {
    const { deps } = fakeDeps(RUNS);
    const row = await buildReport({ id: "org-a", name: "A", hourlyRateCents: 12000, timeZone: null }, { year: 2026, month: 11 }, deps);
    expect(row.value_cents).toBe(20000 + 6000);   // 100 min and 30 min at $120 an hour
  });
});

// ---------------------------------------------------------------------------
// Sending through notify(), with a pretend notifications database and Resend
// ---------------------------------------------------------------------------
describe("sending through the alert choices", () => {
  function notifyStore(prefs: Record<string, object>) {
    const deliveries: { status: string; channel: string }[] = [];
    const store: NotifyStore = {
      loadRecipient: async (userId) => ({ email: `${userId}@example.test`, prefs: { results: prefs[userId] } }),
      insertNotification: async () => "notif-1",
      insertDeliveries: async (rows) => rows.map((r, i) => {
        deliveries.push({ status: r.status, channel: r.channel });
        return { id: `d${i}`, channel: r.channel, status: r.status };
      }),
      updateDelivery: async () => {},
      listDigestItems: async () => [],
      listDigestUsers: async () => [],
      listPushSubscriptions: async () => [],
      removePushSubscription: async () => {},
      markPushSubscriptionUsed: async () => {},
    };
    return { store, deliveries };
  }

  it("emails the report itself, right away even for digest users, and nothing to someone who switched email off", async () => {
    const { deps } = fakeDeps(RUNS);
    const { store, deliveries } = notifyStore({ "member-a": { email: false }, "owner-a": { digest: true } });
    deps.notify = (userId, payload, email) => notify(userId, "results", payload, store, { email, instant: true });
    const row = await buildReport({ id: "org-a", name: "Client A", hourlyRateCents: 7500, timeZone: null }, { year: 2026, month: 11 }, deps);
    const { id } = await deps.saveReport(row);
    expect(await sendReport({ id: "org-a", name: "Client A", hourlyRateCents: 7500, timeZone: null }, row, id, 1, deps)).toBe(2);
    // Only the Owner got an email (the Member switched email off: alert in the portal only).
    expect(sent.map((e) => e.to)).toEqual(["owner-a@example.test"]);
    expect(deliveries).toEqual([{ channel: "email", status: "queued" }]);
    expect(sent[0].subject).toBe("Your November 2026 value report for Client A");
    expect(sent[0].text).toContain("Value: $162.50");
    expect(sent[0].text).toMatch(/\/results$/m);
  });
});

// ---------------------------------------------------------------------------
// The email
// ---------------------------------------------------------------------------
describe("the email", () => {
  const report = math.buildReportRow({
    orgId: "org", month: { year: 2026, month: 11 }, timeZone: NY, hourlyRateCents: 7500, now: DEC_1,
    current: [{ automation_id: "a1", name: "<b>Jane's</b> bot", runs: 3, tasks_done: 1200, minutes_saved: 750 }],
    previous: [{ automation_id: "a1", name: "x", runs: 1, tasks_done: 1000, minutes_saved: 600 }],
  });

  it("says the totals, the comparison and each automation, with names escaped", () => {
    const email = valueReportEmail({ to: "o@example.test", orgName: "A & B <Co>", report, idempotencyKey: "k" });
    expect(email.subject).toBe("Your November 2026 value report for A & B <Co>");
    expect(email.html).toContain("A &amp; B &lt;Co&gt;");
    expect(email.html).toContain("&lt;b&gt;Jane&#39;s&lt;/b&gt; bot");
    expect(email.html).not.toContain("<b>Jane");
    expect(email.text).toContain("Tasks done: 1,200");
    expect(email.text).toContain("Hours saved: 12.5");
    expect(email.text).toContain("Value: $937.50");
    expect(email.text).toContain("Up 25% from October, when they saved 10 hours worth $750.00.");
    expect(email.text).toContain("$75.00");
    // The button opens the client's Results dashboard (stage 3).
    expect(email.text).toMatch(/Open the portal: \S*\/results$/m);
    expect(email.text).toContain("on the Results page");
    expect(email.idempotencyKey).toBe("k");
  });

  it("words the comparison for down, same and nothing before", () => {
    const base = { month: "2026-11-01", prev_minutes_saved: 60 };
    expect(comparisonLine({ ...base, value_cents: 500, prev_value_cents: 1000 })).toMatch(/^Down 50% from October/);
    expect(comparisonLine({ ...base, value_cents: 1000, prev_value_cents: 1000 })).toMatch(/^About the same as October/);
    expect(comparisonLine({ ...base, value_cents: 1000, prev_value_cents: 0 })).toBe("There is nothing to compare with in October.");
    expect(comparisonLine({ month: "2027-01-01", value_cents: 1, prev_value_cents: 0, prev_minutes_saved: 0 })).toMatch(/December/);
    expect(monthLabel("2026-01-01")).toBe("January 2026");
  });
});

// ---------------------------------------------------------------------------
// The job's door
// ---------------------------------------------------------------------------
describe("GET /api/jobs/value-report", () => {
  it("runs only for Vercel Cron's secret", async () => {
    vi.doMock("../src/lib/reports/job", () => ({ runMonthlyReports: fakeRun }));
    const { GET } = await import("../src/app/api/jobs/value-report/route");
    process.env.CRON_SECRET = "a-long-random-cron-secret-123";
    const call = (auth?: string) => GET(new Request("https://app.example.test/api/jobs/value-report",
      { headers: auth ? { authorization: auth } : {} }));
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect(fakeRun).not.toHaveBeenCalled();
    const ok = await call("Bearer a-long-random-cron-secret-123");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, due: true, sent: 2, skippedNoRuns: 1, alreadySent: 0, failed: 0 });
    fakeRun.mockRejectedValueOnce(new Error("boom"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call("Bearer a-long-random-cron-secret-123")).status).toBe(500);
    errors.mockRestore();
    delete process.env.CRON_SECRET;
  });
});
