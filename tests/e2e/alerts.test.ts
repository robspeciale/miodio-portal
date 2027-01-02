// End-to-end proof of alerts, in a real browser (Chromium via Playwright),
// against a full local Supabase (with its data API) and the running portal.
//
// What it proves:
//   * a client's reply in a thread alerts the company's assigned manager
//     (and nobody else): the in-app alert row appears, says which company,
//     links the client's workspace, and never copies the message text;
//   * the bell shows the unread count and opens a dropdown (unread first,
//     more on scrolling); opening one marks it read and goes to its page;
//   * the Notifications page (/alerts) filters, sorts, searches, loads more,
//     and marks or archives several at once, with undo;
//   * nobody reads or changes someone else's.
// Screenshots (phone and desktop, dark and light) go to .shots/.
//
// Skipped unless E2E_SUPABASE_URL is set. How to run: see the top of
// tests/e2e/auth-flow.test.ts (same setup).
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { savePicture } from "./picture";
import { acceptTerms } from "./accept-terms";

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = join(__dirname, "../../.shots");
const PASSWORD = "E2e-password-123";

// Playwright is preinstalled on the machine, not a project dependency, so its
// types are not available to the type checker here: use loose stand-ins.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

describe.skipIf(!SUPABASE_URL)("alerts, end to end in a browser", () => {
  const run = Date.now();
  // Unique emails, so this file never collides with the other browser tests.
  const emails = {
    owner: `e2e-alerts-owner-${run}@example.test`,
    member: `e2e-alerts-member-${run}@example.test`,
    manager: `e2e-alerts-manager-${run}@example.test`,
  };
  const ids = { owner: "", member: "", manager: "", org: "", thread: "" };
  const orgName = `E2E Alerts ${run}`;
  const REPLY = `Private reply ${run}: the gate code is 4321`;
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  async function newPage(theme: "dark" | "light" = "dark", size: keyof typeof VIEWPORTS = "desktop"): Promise<Page> {
    const context = await browser.newContext({ viewport: VIEWPORTS[size], deviceScaleFactor: 1, colorScheme: theme });
    if (theme === "light") await context.addCookies([{ name: "theme", value: "light", url: APP }]);
    return context.newPage();
  }
  async function signIn(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
  }
  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `${name}.png`), fullPage: true });
  // Where the page is and what it says, for a clear failure message in CI.
  async function context(page: Page) {
    const main = await page.locator("main").first().textContent().catch(() => "(no main)");
    return `at ${page.url()}: ${String(main).replace(/\s+/g, " ").slice(0, 600)}`;
  }
  const alertsOf = async (userId: string) =>
    (await db.query("select kind, title, body, link, org_id, read_at from public.notifications where user_id = $1 order by created_at", [userId])).rows;

  const alertIds = async (userId: string) =>
    (await db.query("select id from public.notifications where user_id = $1", [userId])).rows.map((r) => r.id as string);

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    for (const key of ["owner", "member", "manager"] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email: emails[key], password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      ids[key] = data.user.id;
    }
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
    ids.org = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [orgName]);
    await db.query(`insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'member')`,
      [ids.org, ids.owner, ids.member]);
    // The team member who manages this client (no sign-in needed here).
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'Alert Manager')",
      [ids.manager, emails.manager]);
    await db.query("insert into public.org_assignments (org_id, staff_user_id) values ($1, $2)", [ids.org, ids.manager]);
    // The AI Assistant is switched off in this thread: with it on (the
    // default), its "needs a person" alert can land before or after the
    // reply alert, which made this test pass or fail by timing alone.
    ids.thread = await one("insert into public.threads (org_id, subject, created_by, assistant_on) values ($1, 'Site launch', $2, false) returning id",
      [ids.org, ids.owner]);

    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup, with the retention switch like the other browser
    // tests (some rows under a company are "never edited").
    if (ids.org) {
      await db?.query("begin");
      await db?.query("set local app.retention_delete = 'on'");
      await db?.query("delete from public.organizations where id = $1", [ids.org]).catch(() => {});
      await db?.query("commit").catch(() => {});
    }
    if (ids.manager) await db?.query("delete from public.staff_members where user_id = $1", [ids.manager]).catch(() => {});
    for (const id of [ids.owner, ids.member, ids.manager]) if (id) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("a client's reply alerts the assigned manager only, without the message text", async () => {
    const page = await newPage();
    await signIn(page, emails.owner);
    await page.goto(`${APP}/messages/${ids.thread}`);
    await page.getByLabel("Write a message").fill(REPLY);
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByTestId("message").filter({ hasText: REPLY }).waitFor().catch(async (e: Error) => {
      throw new Error(`reply not shown ${await context(page)}: ${e.message}`);
    });
    await page.context().close();

    // The alert is written just after the answer (Next.js after()): wait for it.
    let rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 40 && rows.length === 0; i++) {
      rows = await alertsOf(ids.manager);
      if (!rows.length) await new Promise((r) => setTimeout(r, 250));
    }
    expect(rows).toEqual([{
      kind: "messages", title: `New message from ${orgName}`, body: "Open the client's workspace to read it.",
      link: `/team/clients/${ids.org}`, org_id: ids.org, read_at: null,
    }]);
    expect(JSON.stringify(rows)).not.toContain("4321");
    // The writer and the other client person hear nothing about it.
    expect(await alertsOf(ids.owner)).toEqual([]);
    expect(await alertsOf(ids.member)).toEqual([]);
    // Its delivery records: email skipped without a Resend key, or sent with one.
    const deliveries = await db.query(
      "select d.channel, d.status from public.notification_deliveries d join public.notifications n on n.id = d.notification_id where n.user_id = $1",
      [ids.manager]);
    expect(deliveries.rows.map((r) => r.channel)).toContain("email");
  }, 120_000);

  // Notifications for the Owner, as notify() writes them. "ago" is a Postgres interval.
  const add = (kind: string, title: string, body: string, link: string | null, ago: string, read = false) => db.query(
    `insert into public.notifications (user_id, org_id, kind, title, body, link, created_at, read_at)
     values ($1, $2, $3, $4, $5, $6, now() - $7::interval, case when $8 then now() end)`,
    [ids.owner, ids.org, kind, title, body, link, ago, read]);
  const bellSays = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true }).waitFor();

  it("the bell opens a dropdown: unread first, more on scrolling, and opening one marks it read", async () => {
    await add("projects", "The team shared a new file", "Open Files to see it.", "/files", "10 seconds", true);
    await add("messages", "New message from the team", "Open the conversation to read it and reply.", `/messages/${ids.thread}`, "5 minutes");
    // Exactly 24 hours ago is "Yesterday" at any time of day. (26 hours was two days
    // back when the tests ran between midnight and 2 AM Eastern.)
    await add("billing", "Your invoice is ready", "Open Billing to see it.", "/billing", "24 hours");
    await add("security", "Someone signed in to your account", "No page to open.", null, "3 days");
    for (let i = 1; i <= 40; i++) await add("results", `Weekly report ${i}`, "Open Results to see it.", "/results", `${i * 5 + 5} days`, true);

    const page = await newPage();
    await signIn(page, emails.owner);
    const bell = page.getByTestId("alert-bell");
    await bellSays(page, "Notifications, 3 unread");
    await bell.click();
    const panel = page.getByTestId("alert-panel");
    const items = page.getByTestId("alert-panel-item");
    await items.first().waitFor().catch(async (e: Error) => { throw new Error(`dropdown empty ${await context(page)}: ${e.message}`); });
    expect(page.url()).toBe(`${APP}/home`); // it stays on the page
    // Unread ones first, although the file is newer.
    const titles = await items.allTextContents();
    expect(titles.slice(0, 4).map((x: string) => /message|invoice|signed in|file/.exec(x)?.[0])).toEqual(["message", "invoice", "signed in", "file"]);
    await shot(page, "alerts-panel-desktop-dark");

    // Scrolling loads the rest, a few at a time, each one once.
    expect(await items.count()).toBeLessThan(44);
    for (let i = 0; i < 40 && (await items.count()) < 44; i++) {
      await items.last().scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
    }
    expect(await items.count()).toBe(44);
    expect(new Set(await items.locator("a, button").evaluateAll((els: Element[]) => els.map((e) => e.textContent).filter((x) => x?.includes("Weekly")))).size).toBe(40);

    // The blue dot marks one read and stays here; Escape closes.
    await page.getByRole("button", { name: "Mark as read: Someone signed in to your account" }).click();
    await bellSays(page, "Notifications, 2 unread");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });

    // Pressing one opens its page and marks it read.
    await bell.click();
    await items.filter({ hasText: "New message from the team" }).getByRole("link").click();
    await page.waitForURL(`${APP}/messages/${ids.thread}`);
    await bellSays(page, "Notifications, 1 unread");
    await panel.waitFor({ state: "detached" });

    // The number follows by itself: back on the tab, the bell looks again.
    await add("approvals", "The team sent something for your approval", "Open it to review.", "/approvals", "1 second");
    await page.waitForTimeout(5_200); // it does not look twice within 5 seconds
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await bellSays(page, "Notifications, 2 unread");

    await bell.click();
    await panel.getByRole("link", { name: "View all" }).click();
    await page.waitForURL(`${APP}/alerts`);
    await page.getByTestId("alert-item").first().waitFor();
    await page.context().close();
  }, 120_000);

  it("the Notifications page filters, sorts, searches, loads more, and archives with undo", async () => {
    const page = await newPage();
    await signIn(page, emails.owner);
    await page.goto(`${APP}/alerts`);
    const items = page.getByTestId("alert-item");
    const first = () => items.first().textContent();
    // Waits until the list has exactly this many.
    const has = async (n: number) => {
      for (let i = 0; i < 60 && (await items.count()) !== n; i++) await page.waitForTimeout(100);
      if ((await items.count()) !== n) throw new Error(`wanted ${n}, got ${await items.count()} ${await context(page)}`);
    };
    await items.first().waitFor();
    for (const heading of ["Today", "Yesterday", "Earlier"]) await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    await shot(page, "alerts-desktop-dark");

    // Scrolling loads the older ones.
    for (let i = 0; i < 40 && (await items.count()) < 45; i++) { await items.last().scrollIntoViewIfNeeded(); await page.waitForTimeout(100); }
    await has(45);

    // Tabs, type, date, sorting and search; the address remembers them.
    await page.getByRole("button", { name: /^Unread/ }).click();
    await has(2);
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.getByLabel("Type", { exact: true }).selectOption("billing");
    await has(1);
    await page.reload();
    await has(1);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.getByLabel("Date", { exact: true }).selectOption("7");
    await has(5);
    await page.getByLabel("Sort by").selectOption("oldest");
    await page.waitForURL(/sort=oldest/);
    for (let i = 0; i < 60 && !(await first())?.includes("signed in"); i++) await page.waitForTimeout(100);
    expect(await first()).toContain("Someone signed in");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.getByLabel("Search notifications").fill("report 40");
    await has(1);
    await page.getByLabel("Search notifications").fill("50%_off");
    await page.getByTestId("alert-empty").waitFor();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await has(25);

    // Pick two and archive them; undo; archive again; find them under Archived.
    const pick = async () => {
      await page.getByLabel("Select: Your invoice is ready").check();
      await page.getByLabel("Select: Someone signed in to your account").check();
      await page.getByTestId("alert-actions").getByRole("button", { name: "Archive" }).click();
      await page.getByText("2 notifications archived.").waitFor();
    };
    await page.getByLabel("Select: Your invoice is ready").check();
    await page.getByTestId("alert-actions").waitFor();
    await savePicture(page, { path: join(SHOTS, "alerts-selected-desktop-dark.png") });
    await pick();
    await bellSays(page, "Notifications, 1 unread"); // an archived one no longer counts
    await page.getByRole("button", { name: "Undo" }).click();
    await items.filter({ hasText: "Your invoice is ready" }).waitFor();
    await bellSays(page, "Notifications, 2 unread");
    await pick();
    await page.getByRole("button", { name: "Archived", exact: true }).click();
    await has(2);
    await page.getByRole("button", { name: "Move back to list" }).first().click();
    await has(1);

    // One marked unread again, then everything read, seen by the bell too.
    await page.getByRole("button", { name: "All", exact: true }).click();
    await items.filter({ hasText: "shared a new file" }).getByRole("button", { name: "Mark as unread" }).click();
    await items.filter({ hasText: "shared a new file" }).getByRole("button", { name: "Mark as read" }).waitFor();
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await bellSays(page, "Notifications");
    const left = await db.query("select count(*)::int as n from public.notifications where user_id = $1 and read_at is null and archived_at is null", [ids.owner]);
    expect(left.rows[0].n).toBe(0);
    await page.context().close();
  }, 120_000);

  it("the addresses behind it answer nobody else, and refuse odd requests", async () => {
    expect((await fetch(`${APP}/api/alerts`)).status).toBe(404);
    expect((await fetch(`${APP}/api/alerts/unread`)).status).toBe(404);
    const page = await newPage();
    await signIn(page, emails.member);
    const theirs = (await alertIds(ids.owner))[0];
    const send = (body: string, type = "application/json") => page.evaluate(
      async ([b, t]: string[]) => (await fetch("/api/alerts", { method: "POST", headers: { "content-type": t }, body: b })).status, [body, type]);
    // Someone else's notification: nothing changes (the database's row rule).
    expect(await send(JSON.stringify({ action: "archive", ids: [theirs] }))).toBe(200);
    expect((await db.query("select archived_at from public.notifications where id = $1", [theirs])).rows[0].archived_at).toBeNull();
    expect(await send(JSON.stringify({ action: "delete", ids: [theirs] }))).toBe(400);
    expect(await send(JSON.stringify({ action: "archive", all: true }))).toBe(400);
    expect(await send(JSON.stringify({ action: "read", all: true }), "text/plain")).toBe(415);
    await page.context().close();
  }, 60_000);

  it("fits phones and both themes", async () => {
    await db.query("update public.notifications set read_at = null where user_id = $1 and kind in ('messages', 'billing', 'approvals')", [ids.owner]);
    for (const theme of ["dark", "light"] as const) {
      for (const size of ["desktop", "phone"] as const) {
        const p = await newPage(theme, size);
        await signIn(p, emails.owner);
        await p.getByTestId("alert-bell").click();
        await p.getByTestId("alert-panel-item").first().waitFor();
        await savePicture(p, { path: join(SHOTS, `alerts-panel-${size}-${theme}.png`) });
        const box = await p.getByTestId("alert-panel").boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORTS[size].width);
        expect(box.y + box.height).toBeLessThanOrEqual(VIEWPORTS[size].height);
        await p.goto(`${APP}/alerts`);
        await p.getByTestId("alert-item").first().waitFor();
        await savePicture(p, { path: join(SHOTS, `alerts-${size}-${theme}.png`) });
        expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(VIEWPORTS[size].width);
        await p.context().close();
      }
    }
  }, 120_000);
});
