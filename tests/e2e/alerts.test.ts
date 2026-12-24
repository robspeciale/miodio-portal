// End-to-end proof of alerts, in a real browser (Chromium via Playwright),
// against a full local Supabase (with its data API) and the running portal.
//
// What it proves:
//   * a client's reply in a thread alerts the company's assigned manager
//     (and nobody else): the in-app alert row appears, says which company,
//     links the client's workspace, and never copies the message text;
//   * the bell in the client's top bar shows the unread count; /alerts lists
//     the alerts; "Mark as read" and "Open" mark them read, and "Open" goes
//     to the alert's page.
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

  it("the bell shows the unread count; /alerts marks alerts read and opens their page", async () => {
    // Two alerts for the Owner, as notify() writes them.
    await db.query(
      `insert into public.notifications (user_id, org_id, kind, title, body, link, created_at) values
         ($1, $2, 'messages', 'New message from the team', 'Open the conversation to read it and reply.', $3, now() - interval '5 minutes'),
         ($1, $2, 'projects', 'The team shared a new file', 'Open Files to see it.', '/files', now())`,
      [ids.owner, ids.org, `/messages/${ids.thread}`]);

    const page = await newPage();
    await signIn(page, emails.owner);
    const bell = page.getByTestId("alert-bell");
    expect(await bell.getAttribute("aria-label")).toBe("Alerts, 2 unread");
    await bell.click();
    await page.waitForURL(`${APP}/alerts`);
    const items = page.getByTestId("alert-item");
    await items.first().waitFor().catch(async (e: Error) => { throw new Error(`no alerts listed ${await context(page)}: ${e.message}`); });
    expect(await items.count()).toBe(2);
    await shot(page, "alerts-desktop-dark");

    // Mark the newest (the file) read.
    await items.filter({ hasText: "shared a new file" }).getByRole("button", { name: "Mark as read" }).click();
    await page.getByTestId("alert-item").filter({ hasText: "shared a new file" })
      .getByRole("button", { name: "Mark as read" }).waitFor({ state: "detached" });
    expect(await page.getByTestId("alert-bell").getAttribute("aria-label")).toBe("Alerts, 1 unread");

    // Open the message alert: it goes to the thread and is marked read.
    await page.getByTestId("alert-item").filter({ hasText: "New message from the team" }).getByRole("button", { name: "Open" }).click();
    await page.waitForURL(`${APP}/messages/${ids.thread}`);
    const unread = await db.query("select count(*)::int as n from public.notifications where user_id = $1 and read_at is null", [ids.owner]);
    expect(unread.rows[0].n).toBe(0);
    expect(await page.getByTestId("alert-bell").getAttribute("aria-label")).toBe("Alerts");
    await page.context().close();

    for (const theme of ["dark", "light"] as const) {
      for (const size of ["desktop", "phone"] as const) {
        const p = await newPage(theme, size);
        await signIn(p, emails.owner);
        await p.goto(`${APP}/alerts`);
        await p.getByTestId("alert-item").first().waitFor();
        await shot(p, `alerts-${size}-${theme}`);
        await p.context().close();
      }
    }
  }, 120_000);
});
