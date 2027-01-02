// End-to-end proof of the team screens (stage 1), in a real browser
// (Chromium via Playwright), against a full local Supabase and the running portal.
//
// What it proves:
//   * a manager must pass two-factor before any team page opens;
//   * the dashboard shows the real counts for the manager's own clients
//     only (one approval waiting, one unread client message, one held
//     Strategy Session, one new lead), and nothing of a client they do not
//     manage;
//   * the leads list shows the lead, its page shows the Live plan, and
//     Confirm turns a held Strategy Session into a confirmed one;
//   * an admin creates a client company with its first Owner invitation and
//     a manager;
//   * the admin creates a project, a milestone, an update and an approval
//     item, which the client's Owner can then read (checked in the database
//     through row-level security, as that Owner);
//   * the admin archives the client.
// It saves screenshots under .shots/ (desktop 1440x900, dark and light).
//
// Skipped unless E2E_SUPABASE_URL is set. How to run it: see the top of
// tests/e2e/auth-flow.test.ts (same setup).
import { createHmac } from "node:crypto";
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

// ---------------------------------------------------------------------------
// Authenticator-app codes (RFC 6238 TOTP), as in tests/e2e/auth-flow.test.ts.
// ---------------------------------------------------------------------------
function base32(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/[=\s]/g, "").toUpperCase()]
    .map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}
const timeStep = (at = Date.now()) => Math.floor(at / 30_000);
function totp(secret: string, step = timeStep()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = hmac[19] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// After an authenticator app is set up, the portal shows the person's
// recovery codes once (src/app/account/recovery-codes); confirm they were saved.
async function saveRecoveryCodes(page: Page) {
  await page.waitForURL("**/account/recovery-codes**");
  await page.getByTestId("recovery-codes").waitFor();
  await page.getByRole("button", { name: "I've saved my codes" }).click();
}

describe.skipIf(!SUPABASE_URL)("team screens, end to end in a browser", () => {
  // Unique names per run, so this file never collides with other test files.
  const run = Date.now();
  const managerEmail = `e2e-team-manager-${run}@example.test`;
  const adminEmail = `e2e-team-admin-${run}@example.test`;
  const clientEmail = `e2e-team-client-${run}@example.test`;     // Owner of the seeded client
  const newOwnerEmail = `e2e-team-newowner-${run}@example.test`; // invited by the admin
  const readerEmail = `e2e-team-reader-${run}@example.test`;     // stands in for the new client's Owner
  const clientName = `Harbor Cleaning ${run}`;
  const otherName = `Elsewhere Labs ${run}`;
  const leadName = `Pelican Pest ${run}`;
  const newClientName = `Brightside Co ${run}`;
  const otherApproval = `Other company item ${run}`;
  const userIds: Record<string, string> = {};
  const orgIds: string[] = [];
  let bookingId = "";
  let newOrgId = "";
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let managerState: unknown;
  let adminState: unknown;

  const path = (page: Page) => new URL(page.url()).pathname;
  const one = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows[0];

  // A desktop browser window in dark or light mode, optionally signed in.
  async function newContext(theme: "dark" | "light" = "dark", storageState?: unknown) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme, storageState });
    await context.addCookies([{ name: "theme", value: theme, url: APP }]);
    return context;
  }

  // Signs a team member in and sets up their authenticator app (team
  // accounts must). Returns the signed-in browser state, now at two-factor level.
  async function signInWithTwoFactor(email: string) {
    const context = await newContext();
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL("**/team/setup-2fa");
    // No team page opens before two-factor.
    for (const p of ["/team", "/team/leads", "/team/clients"]) {
      await page.goto(`${APP}${p}`);
      expect(path(page), p).toBe("/team/setup-2fa");
    }
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    const secret = (await secretBox.getAttribute("data-secret"))!;
    await page.getByLabel("6-digit code").fill(totp(secret));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await saveRecoveryCodes(page);
    await page.waitForURL(`${APP}/team`);
    await page.getByRole("heading", { name: "Team dashboard" }).waitFor();
    const state = await context.storageState();
    await context.close();
    return state;
  }

  // Screenshots of one page in dark and light.
  async function shoot(state: unknown, url: string, name: string, ready: (page: Page) => Promise<unknown>) {
    for (const theme of ["dark", "light"] as const) {
      const ctx = await newContext(theme, state);
      const p = await ctx.newPage();
      await p.goto(url);
      await ready(p);
      await savePicture(p, { path: join(SHOTS, `${name}-${theme}.png`), fullPage: true });
      await ctx.close();
    }
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    for (const [key, email] of Object.entries({ manager: managerEmail, admin: adminEmail, client: clientEmail, reader: readerEmail })) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      userIds[key] = data.user.id;
    }
    await db.query(
      `insert into public.staff_members (user_id, role, email, full_name) values
         ($1, 'manager', $2, 'Maya Manager'), ($3, 'admin', $4, 'Alex Admin')`,
      [userIds.manager, managerEmail, userIds.admin, adminEmail]);

    // The manager's client (with its Owner), a client they do NOT manage, and their lead.
    const client = (await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [clientName])).id;
    const other = (await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [otherName])).id;
    const lead = (await one("insert into public.organizations (name, status) values ($1, 'lead') returning id", [leadName])).id;
    orgIds.push(client, other, lead);
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner')", [client, userIds.client]);
    await db.query("insert into public.org_assignments (org_id, staff_user_id) values ($1, $3), ($2, $3)", [client, lead, userIds.manager]);

    // One approval waiting on each client (version 1 sent 4 days ago).
    for (const [org, title] of [[client, `Lead reply email ${run}`], [other, otherApproval]]) {
      const item = (await one(
        "insert into public.approval_items (org_id, title, status, current_version) values ($1, $2, 'waiting', 1) returning id",
        [org, title])).id;
      await db.query(
        "insert into public.approval_versions (org_id, item_id, version, content, created_at) values ($1, $2, 1, 'Hello', now() - interval '4 days')",
        [org, item]);
    }
    // A conversation where the client wrote last and the manager has not looked.
    const thread = (await one("insert into public.threads (org_id, subject) values ($1, 'Launch date') returning id", [client])).id;
    await db.query(
      "insert into public.messages (org_id, thread_id, author_id, kind, body) values ($1, $2, $3, 'client', 'Can we go live Friday?')",
      [client, thread, userIds.client]);

    // The lead: a deal, its Live plan, a held Strategy Session and a note.
    const deal = (await one(
      `insert into public.deals (org_id, stage_id, title, source)
       select $1, id, $2, 'site_chat' from public.pipeline_stages where key = 'session_booked' returning id`,
      [lead, leadName])).id;
    await db.query(
      `insert into public.live_plans (org_id, recommendations, alternatives, picks) values
         ($1, '[{"offer": "ai_fibers", "reason": "You want reminders sent for you"}]'::jsonb,
              '[{"offer": "custom_software", "reason": "One place to manage everything"}]'::jsonb,
              '["ai_fibers"]'::jsonb)`, [lead]);
    bookingId = (await one(
      `insert into public.bookings (org_id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email, status)
       values ($1, 'clarity_remote', $2, now() + interval '3 days', now() + interval '3 days 1 hour', 'Pat Pelican', 'pat@example.test', 'held')
       returning id`, [lead, `e2e-team-${run}`])).id;
    await db.query("insert into public.crm_activities (deal_id, org_id, kind, body) values ($1, $2, 'note', 'Free lead account created.')",
      [deal, lead]);

    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup. Approval versions are "never edited" rows; only the
    // retention switch lets them go, inside this one transaction.
    if (newOrgId) orgIds.push(newOrgId);
    await db?.query("begin").catch(() => {});
    await db?.query("set local app.retention_delete = 'on'").catch(() => {});
    await db?.query("delete from public.organizations where id = any($1::uuid[])", [orgIds]).catch(() => {});
    await db?.query("commit").catch(() => {});
    for (const id of [userIds.manager, userIds.admin]) {
      await db?.query("delete from public.staff_members where user_id = $1", [id]).catch(() => {});
    }
    const { data } = (await admin?.auth.admin.listUsers({ perPage: 1000 }).catch(() => ({ data: null }))) ?? { data: null };
    const invited = data?.users.find((u: { email?: string }) => u.email === newOwnerEmail);
    for (const id of [...Object.values(userIds), invited?.id].filter(Boolean)) {
      await admin?.auth.admin.deleteUser(id as string).catch(() => {});
    }
    await db?.end();
  });

  it("a manager passes two-factor, then sees the counts for their own clients", async () => {
    managerState = await signInWithTwoFactor(managerEmail);
    const context = await newContext("dark", managerState);
    const page = await context.newPage();
    await page.goto(`${APP}/team`);
    await page.getByRole("heading", { name: "Team dashboard" }).waitFor();
    // One of each: the other company's approval is not counted.
    for (const id of ["stat-approvals", "stat-unread", "stat-held", "stat-leads"]) {
      await expect(page.getByTestId(id).textContent(), id).resolves.toBe("1");
    }
    await page.getByText(`Lead reply email ${run}`).waitFor();
    await page.getByText("Launch date").first().waitFor();
    await expect(page.getByText(otherApproval).count()).resolves.toBe(0);
    await expect(page.getByText(otherName).count()).resolves.toBe(0);
    await context.close();

    await shoot(managerState, `${APP}/team`, "team-dashboard",
      (p) => p.getByRole("heading", { name: "Team dashboard" }).waitFor());
  }, 120_000);

  it("the leads list shows the lead, and Confirm turns the held session into a confirmed one", async () => {
    const context = await newContext("dark", managerState);
    const page = await context.newPage();
    await page.goto(`${APP}/team/leads`);
    await page.getByRole("link", { name: leadName }).waitFor();
    await page.getByText("Session booked").first().waitFor();
    await shoot(managerState, `${APP}/team/leads`, "team-leads", (p) => p.getByRole("link", { name: leadName }).waitFor());

    await page.getByRole("link", { name: leadName }).click();
    await page.getByRole("heading", { name: leadName }).waitFor();
    // The Live plan: what the chat recommended and why.
    await page.getByText("You want reminders sent for you").waitFor();
    await shoot(managerState, page.url(), "team-lead", (p) => p.getByRole("heading", { name: leadName }).waitFor());

    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await page.getByText("Booking confirmed. The time is final.").waitFor();
    const row = await one("select status, decided_by from public.bookings where id = $1", [bookingId]);
    expect(row).toEqual({ status: "confirmed", decided_by: userIds.manager });
    // Nothing held is left to decide on this lead.
    await expect(page.getByRole("button", { name: "Confirm", exact: true }).count()).resolves.toBe(0);
    await context.close();
  }, 120_000);

  it("an admin creates a client company with its first Owner invitation", async () => {
    adminState = await signInWithTwoFactor(adminEmail);
    const context = await newContext("dark", adminState);
    const page = await context.newPage();
    await page.goto(`${APP}/team/clients`);
    const form = page.locator("#new-client");
    await form.getByLabel("Company name").fill(newClientName);
    await form.getByLabel("Owner's email").fill(newOwnerEmail);
    await form.getByLabel("Owner's name (optional)").fill("Nina Owner");
    // A select wrapped in its label is named "Manager" plus the chosen option,
    // so find it by its field name.
    await form.locator("select[name=manager]").selectOption(userIds.manager);
    await form.getByRole("button", { name: "Create client and invite Owner" }).click();
    await page.waitForURL(/\/team\/clients\/[0-9a-f-]{36}/);
    await page.getByText("Client created.").waitFor();
    // No problem with the manager or the invitation email.
    await expect(page.getByText(/could not be sent|can't do that|missing or too long|already in|went wrong/).count()).resolves.toBe(0);
    newOrgId = path(page).split("/").pop()!;

    const org = await one("select name, status from public.organizations where id = $1", [newOrgId]);
    expect(org).toEqual({ name: newClientName, status: "client" });
    const invite = await one(
      "select email, client_role, accepted_at, revoked_at from public.invitations where org_id = $1", [newOrgId]);
    expect(invite).toEqual({ email: newOwnerEmail, client_role: "owner", accepted_at: null, revoked_at: null });
    const assigned = await one("select count(*)::int as n from public.org_assignments where org_id = $1 and staff_user_id = $2",
      [newOrgId, userIds.manager]);
    expect(assigned.n).toBe(1);
    await context.close();

    await shoot(adminState, `${APP}/team/clients`, "team-clients", (p) => p.getByRole("link", { name: newClientName }).waitFor());
  }, 120_000);

  it("the admin posts a project and an approval item, which the client's Owner can read", async () => {
    const context = await newContext("dark", adminState);
    const page = await context.newPage();
    await page.goto(`${APP}/team/clients/${newOrgId}`);
    await page.getByRole("heading", { name: newClientName }).waitFor();

    // A project...
    await page.locator("#new-project > summary").click();
    await page.locator("#new-project").getByLabel("Project name").fill("Lead bots");
    await page.locator("#new-project").getByRole("button", { name: "Create project" }).click();
    await page.getByText("Project created.").waitFor();
    // ...a milestone and an update on it...
    const card = page.getByTestId("project-card");
    await card.getByLabel("New milestone").fill("Kickoff");
    await card.getByRole("button", { name: "Add milestone" }).click();
    await page.getByText("Milestone added.").waitFor();
    await page.getByTestId("project-card").getByLabel("Post an update (the client sees this)").fill("Kickoff booked for Monday.");
    await page.getByTestId("project-card").getByRole("button", { name: "Post update" }).click();
    await page.getByText(/Update posted/).waitFor();
    // ...and an item for the client's approval, with its first version.
    await page.locator("#new-approval > summary").click();
    const approval = page.locator("#new-approval");
    await approval.getByLabel("Approval title").fill("Welcome email");
    await approval.getByLabel("Project").selectOption({ label: "Lead bots" });
    await approval.getByLabel("What the client reviews").fill("Hi there, welcome aboard.");
    await approval.getByRole("button", { name: "Send to the client" }).click();
    await page.getByText(/Sent for approval/).waitFor();
    await page.getByText("Welcome email").first().waitFor();
    await context.close();
    await shoot(adminState, `${APP}/team/clients/${newOrgId}`, "team-workspace",
      (p) => p.getByRole("heading", { name: newClientName }).waitFor());

    // The Owner joins (as if they accepted the invitation), then reads with
    // their own rights: the database's row-level security decides.
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner')", [newOrgId, userIds.reader]);
    await db.query("begin");
    try {
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claims', $1, true)",
        [JSON.stringify({ sub: userIds.reader, role: "authenticated", aal: "aal1" })]);
      const items = (await db.query("select title, status, current_version from public.approval_items where org_id = $1", [newOrgId])).rows;
      const versions = (await db.query("select content from public.approval_versions where org_id = $1", [newOrgId])).rows;
      const updates = (await db.query("select body from public.project_updates where org_id = $1", [newOrgId])).rows;
      expect(items).toEqual([{ title: "Welcome email", status: "waiting", current_version: 1 }]);
      expect(versions).toEqual([{ content: "Hi there, welcome aboard." }]);
      expect(updates).toEqual([{ body: "Kickoff booked for Monday." }]);
    } finally {
      await db.query("rollback");
    }
  }, 120_000);

  it("the admin archives the client", async () => {
    const context = await newContext("dark", adminState);
    const page = await context.newPage();
    await page.goto(`${APP}/team/clients/${newOrgId}`);
    await page.getByText("Archive client", { exact: true }).click();
    await page.getByRole("button", { name: "Yes, archive this client" }).click();
    await page.getByText(/Client archived/).waitFor();
    const org = await one("select status, work_ended_at is not null as ended from public.organizations where id = $1", [newOrgId]);
    expect(org).toEqual({ status: "past", ended: true });
    await context.close();
  }, 60_000);
});
