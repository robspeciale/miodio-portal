// End-to-end proof of the client portal (stage 1), in a real browser
// (Chromium via Playwright), against a full local Supabase and the running portal.
//
// What it proves:
//   * a client Owner signs in and lands on /home, which shows their project,
//     the number of approvals waiting and of unread conversations, read from
//     the real database through row-level security;
//   * the project page shows the milestones, the team's updates and the files;
//   * a client of ANOTHER company cannot open that project (they get the
//     "not found" page, and the project's name never appears);
//   * signed-out visitors are sent to sign-in from the portal's pages.
// It saves screenshots under .shots/ (phone 390x844 and desktop 1440x900,
// dark and light) for a visual check.
//
// Skipped unless E2E_SUPABASE_URL is set. How to run it: see the top of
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

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;

describe.skipIf(!SUPABASE_URL)("client portal, end to end in a browser", () => {
  // Unique names per run, so this file never collides with other test files.
  const run = Date.now();
  const ownerEmail = `e2e-hub-owner-${run}@example.test`;
  const otherEmail = `e2e-hub-other-${run}@example.test`;
  const projectName = `Lead bots ${run}`;
  const otherProjectName = `Other company project ${run}`;
  const userIds: string[] = [];
  const orgIds: string[] = [];
  let projectId = "";
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  // The Owner's signed-in browser state, reused for every screenshot size and theme.
  let ownerState: unknown;

  const path = (page: Page) => new URL(page.url()).pathname;

  // A browser window of a given size and theme, optionally already signed in.
  async function newContext(size: keyof typeof SIZES, theme: "dark" | "light", storageState?: unknown) {
    const context = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 1, colorScheme: theme, storageState });
    await context.addCookies([{ name: "theme", value: theme, url: APP }]);
    return context;
  }
  async function signIn(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
  }
  // Runs one query as the database owner and returns the first row.
  const one = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows[0];

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    // Two client accounts with passwords (made through the Auth admin API).
    for (const email of [ownerEmail, otherEmail]) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      userIds.push(data.user.id);
    }
    const [owner, other] = userIds;

    // Company A (with the Owner) and company B (with the other client).
    const orgA = (await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`Brightside ${run}`])).id;
    const orgB = (await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`Elsewhere ${run}`])).id;
    orgIds.push(orgA, orgB);
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($3, $4, 'owner')",
      [orgA, owner, orgB, other]);
    await db.query("insert into public.profiles (user_id, display_name) values ($1, 'Dana Tester')", [owner]);

    // Company A's project: three milestones, two updates, one file.
    projectId = (await one(
      `insert into public.projects (org_id, name, status, start_date, due_date, summary)
       values ($1, $2, 'in_progress', '2026-11-25', '2026-12-15', 'Bots that answer leads and send reminders.') returning id`,
      [orgA, projectName])).id;
    await db.query(
      `insert into public.project_milestones (org_id, project_id, position, title, status, due_date, completed_at) values
         ($1, $2, 1, 'Kickoff', 'done', '2026-11-25', now() - interval '10 days'),
         ($1, $2, 2, 'Build bots', 'in_progress', '2026-12-08', null),
         ($1, $2, 3, 'All bots live', 'upcoming', '2026-12-15', null)`,
      [orgA, projectId]);
    await db.query(
      `insert into public.project_updates (org_id, project_id, body, created_at) values
         ($1, $2, 'Kickoff done. We have your logins.', now() - interval '9 days'),
         ($1, $2, 'Inbox and calendar connected. Two bots are live.', now() - interval '1 day')`,
      [orgA, projectId]);
    await db.query(
      `insert into public.files (org_id, project_id, name, size_bytes, mime_type, sha256, storage_path)
       values ($1, $2, 'Brand guide.pdf', 3250000, 'application/pdf', repeat('a', 64), $3)`,
      [orgA, projectId, `${orgA}/brand-guide-${run}.pdf`]);

    // One approval waiting (version 1 posted) and one already approved (not counted).
    for (const [title, status] of [["Lead reply email", "waiting"], ["Logo", "approved"]]) {
      const item = (await one(
        `insert into public.approval_items (org_id, project_id, title, status, current_version)
         values ($1, $2, $3, $4, 1) returning id`, [orgA, projectId, title, status])).id;
      await db.query("insert into public.approval_versions (org_id, item_id, version, content) values ($1, $2, 1, 'Hello')",
        [orgA, item]);
    }

    // One conversation with a message from the team the Owner has not read.
    const thread = (await one("insert into public.threads (org_id, project_id, subject) values ($1, $2, 'Launch') returning id",
      [orgA, projectId])).id;
    await db.query("insert into public.messages (org_id, thread_id, kind, body) values ($1, $2, 'staff', 'Version 2 is ready.')",
      [orgA, thread]);

    // Company B's own project, which company A must never see either.
    await db.query("insert into public.projects (org_id, name, status) values ($1, $2, 'planning')", [orgB, otherProjectName]);

    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup: removing the companies removes their projects,
    // files, approvals and threads with them. Approval versions are "never
    // edited" rows; only the retention switch lets them go, as in the
    // retention job, and only inside this one transaction.
    await db?.query("begin").catch(() => {});
    await db?.query("set local app.retention_delete = 'on'").catch(() => {});
    await db?.query("delete from public.organizations where id = any($1::uuid[])", [orgIds]).catch(() => {});
    await db?.query("commit").catch(() => {});
    for (const id of userIds) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("sends signed-out visitors from the portal's pages to sign-in", async () => {
    const context = await newContext("desktop", "dark");
    const page = await context.newPage();
    for (const p of ["/home", "/projects", `/projects/${projectId}`]) {
      await page.goto(`${APP}${p}`);
      expect(path(page), p).toBe("/sign-in");
    }
    await context.close();
  }, 30_000);

  it("home shows the client's project and the real counts", async () => {
    const context = await newContext("desktop", "dark");
    const page = await context.newPage();
    await signIn(page, ownerEmail);
    ownerState = await context.storageState();

    await page.getByRole("heading", { name: "Welcome, Dana" }).waitFor();
    await page.getByRole("heading", { name: projectName }).waitFor();
    // One approval waiting (the approved one is not counted), one unread conversation.
    await page.getByText("One item is waiting for your approval.").waitFor();
    await page.getByText("1 approval waiting").waitFor();
    await page.getByText("You have one unread conversation with the team.").waitFor();
    // The newest update and the file appear too.
    await expect(page.getByText("Inbox and calendar connected. Two bots are live.").first().isVisible()).resolves.toBe(true);
    await expect(page.getByText("Brand guide.pdf").isVisible()).resolves.toBe(true);
    // Another company's project is nowhere on the page.
    await expect(page.getByText(otherProjectName).count()).resolves.toBe(0);
    await context.close();

    for (const size of ["phone", "desktop"] as const) {
      for (const theme of ["dark", "light"] as const) {
        const ctx = await newContext(size, theme, ownerState);
        const p = await ctx.newPage();
        await p.goto(`${APP}/home`);
        await p.getByRole("heading", { name: projectName }).waitFor();
        await savePicture(p, { path: join(SHOTS, `client-home-${size}-${theme}.png`), fullPage: true });
        await p.goto(`${APP}/projects`);
        await p.getByRole("heading", { name: "Your projects" }).waitFor();
        await savePicture(p, { path: join(SHOTS, `client-projects-${size}-${theme}.png`), fullPage: true });
        await ctx.close();
      }
    }
  }, 90_000);

  it("the project page shows milestones, updates and files", async () => {
    const context = await newContext("desktop", "dark", ownerState);
    const page = await context.newPage();
    await page.goto(`${APP}/home`);
    await page.getByRole("link", { name: "Open project" }).click();
    await page.waitForURL(`${APP}/projects/${projectId}`);

    await page.getByRole("heading", { level: 1, name: projectName }).waitFor();
    // The timeline is drawn twice (across the card on wide screens, down it on
    // phones) and only one copy shows, so look for a VISIBLE match.
    // A milestone's title is followed by its status for screen readers
    // ("Kickoff (Done)"), so milestones match on the start of the text.
    const shown = (match: string | RegExp) =>
      page.getByText(match, { exact: true }).filter({ visible: true }).first().isVisible();
    for (const title of ["Kickoff", "Build bots", "All bots live"]) {
      await expect(shown(new RegExp(`^${title} \\(`)), title).resolves.toBe(true);
    }
    for (const text of ["Kickoff done. We have your logins.", "Brand guide.pdf"]) {
      await expect(shown(text), text).resolves.toBe(true);
    }
    await expect(page.getByText("1 of 3", { exact: true }).isVisible()).resolves.toBe(true);
    await context.close();

    for (const size of ["phone", "desktop"] as const) {
      for (const theme of ["dark", "light"] as const) {
        const ctx = await newContext(size, theme, ownerState);
        const p = await ctx.newPage();
        await p.goto(`${APP}/projects/${projectId}`);
        await p.getByRole("heading", { level: 1, name: projectName }).waitFor();
        await savePicture(p, { path: join(SHOTS, `client-project-${size}-${theme}.png`), fullPage: true });
        await ctx.close();
      }
    }
  }, 90_000);

  it("a client of another company cannot open the project", async () => {
    const context = await newContext("desktop", "dark");
    const page = await context.newPage();
    await signIn(page, otherEmail);
    // Their own home shows their own project, not company A's.
    await page.getByRole("heading", { name: otherProjectName }).waitFor();
    await expect(page.getByText(projectName).count()).resolves.toBe(0);

    await page.goto(`${APP}/projects/${projectId}`);
    await page.getByRole("heading", { name: "Project not found" }).waitFor();
    await expect(page.getByText(projectName).count()).resolves.toBe(0);
    await expect(page.getByText("Brand guide.pdf").count()).resolves.toBe(0);
    await savePicture(page, { path: join(SHOTS, "client-project-not-found-desktop-dark.png"), fullPage: true });

    // A made-up address is answered the same way.
    await page.goto(`${APP}/projects/not-a-project`);
    await page.getByRole("heading", { name: "Project not found" }).waitFor();
    await context.close();
  }, 60_000);
});
