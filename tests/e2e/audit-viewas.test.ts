// End-to-end proof of "view as client", the audit log screen and the client
// Owner's access page, in a real browser (Chromium via Playwright), against
// a full local Supabase (with its data API) and the running portal.
//
// What it proves:
//   * a superadmin passes two-factor, starts viewing company A with a reason,
//     lands on A's home and sees A's project, with the read-only banner;
//   * a reply typed while viewing is refused with the friendly "read only"
//     message, and nothing is stored;
//   * team pages wait while viewing (they open the client's home instead);
//   * "End now" ends the session (the database records the end) and the
//     banner disappears;
//   * the audit log lists the view-as start for company A, and the CSV
//     export works and is itself recorded ("audit.export");
//   * company A's Owner sees the session (name, reason) on /account/access.
// Screenshots (desktop, dark and light) go to .shots/.
//
// Skipped unless E2E_SUPABASE_URL is set. How to run: see the top of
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
type BrowserContext = any;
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

describe.skipIf(!SUPABASE_URL)("view as client, audit log and access page, end to end in a browser", () => {
  const run = Date.now();
  // Unique emails and names, so this file never collides with the other browser tests.
  const superEmail = `e2e-viewas-super-${run}@example.test`;
  const ownerEmail = `e2e-viewas-owner-${run}@example.test`;
  const companyName = `E2E ViewAs Co ${run}`;
  const projectName = `Lead reply bots ${run}`;
  const REASON = "Checking how the new invoice displays for the client";
  const ids = { superadmin: "", owner: "", org: "", thread: "", session: "" };
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let team: BrowserContext; // the superadmin's browser, kept between steps

  const path = (page: Page) => new URL(page.url()).pathname;
  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `${name}.png`), fullPage: true });
  async function newContext(theme: "dark" | "light" = "dark") {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
    if (theme === "light") await context.addCookies([{ name: "theme", value: "light", url: APP }]);
    return context;
  }
  // The same page in light mode, then back to dark (the theme is a cookie).
  async function shotBothThemes(page: Page, name: string) {
    await shot(page, `${name}-dark`);
    await page.context().addCookies([{ name: "theme", value: "light", url: APP }]);
    await page.reload();
    await shot(page, `${name}-light`);
    await page.context().addCookies([{ name: "theme", value: "dark", url: APP }]);
    await page.reload();
  }
  async function signInWithPassword(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    for (const [key, email] of [["superadmin", superEmail], ["owner", ownerEmail]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      ids[key] = data.user.id;
    }
    await db.query(
      "insert into public.staff_members (user_id, role, email, full_name) values ($1, 'superadmin', $2, 'E2E Viewing Superadmin')",
      [ids.superadmin, superEmail]);

    // Company A: its Owner, a project and a conversation (written as the database owner).
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
    ids.org = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [companyName]);
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner')", [ids.org, ids.owner]);
    await db.query("insert into public.profiles (user_id, display_name) values ($1, 'Dana Viewas')", [ids.owner]);
    await db.query(
      `insert into public.projects (org_id, name, status, start_date, due_date, summary)
       values ($1, $2, 'in_progress', current_date - 10, current_date + 10, 'Bots that answer leads.')`,
      [ids.org, projectName]);
    ids.thread = await one("insert into public.threads (org_id, subject, created_by) values ($1, 'Invoice question', $2) returning id", [ids.org, ids.owner]);
    await db.query(
      `insert into public.messages (org_id, thread_id, author_id, kind, body) values ($1, $2, $3, 'client', 'Why does the invoice show two lines?')`,
      [ids.org, ids.thread, ids.owner]);

    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup (audit entries can never be deleted, so a user who
    // appears in one may stay; that is expected).
    if (ids.org) {
      await db?.query("begin");
      await db?.query("set local app.retention_delete = 'on'");
      await db?.query("delete from public.organizations where id = $1", [ids.org]).catch(() => {});
      await db?.query("commit").catch(() => {});
    }
    await db?.query("delete from public.staff_members where user_id = $1", [ids.superadmin]).catch(() => {});
    for (const id of [ids.superadmin, ids.owner]) if (id) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("the superadmin passes two-factor", async () => {
    team = await newContext();
    const page = await team.newPage();
    await signInWithPassword(page, superEmail);
    await page.waitForURL("**/team/setup-2fa");
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    const secret = (await secretBox.getAttribute("data-secret"))!;
    await page.getByLabel("6-digit code").fill(totp(secret));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await saveRecoveryCodes(page);
    await page.waitForURL(`${APP}/team`);
    await page.close();
  }, 60_000);

  it("starts viewing company A with a reason and sees A's home, read only, with the banner", async () => {
    const page = await team.newPage();
    await page.goto(`${APP}/team/view-as`);
    await page.getByRole("heading", { name: "View as client" }).waitFor();
    await shotBothThemes(page, "view-as-start");

    // A reason that is too short is refused before anything starts.
    await page.getByLabel("Company").selectOption(ids.org);
    await page.getByLabel("Reason").fill("short");
    await page.getByLabel("Reason").evaluate((el: HTMLTextAreaElement) => el.removeAttribute("minlength"));
    await page.getByRole("button", { name: "Start viewing" }).click();
    await page.getByText("Type a reason of at least 10 characters.").waitFor();

    await page.getByLabel("Reason").fill(REASON);
    await page.getByRole("button", { name: "Start viewing" }).click();
    // On failure, print where the browser ended up, to read in the CI log.
    await page.waitForURL(`${APP}/home`).catch(async (e: unknown) => {
      const started = await db.query("select count(*)::int as n from public.impersonation_sessions where org_id = $1", [ids.org]);
      console.log("DIAG view-as start", page.url(), "sessions:", started.rows[0].n,
        (await page.locator("main").innerText()).slice(-900));
      throw e;
    });

    const banner = page.getByTestId("view-as-banner");
    await banner.waitFor();
    await expect(banner.textContent()).resolves.toContain(`Viewing as ${companyName}`);
    await expect(banner.textContent()).resolves.toContain("Read only");
    await expect(banner.textContent()).resolves.toMatch(/ends in (29|30):\d\d/);
    await page.getByText(projectName).first().waitFor();
    await shotBothThemes(page, "view-as-home");

    const { rows } = await db.query(
      "select id, reason, ended_at from public.impersonation_sessions where org_id = $1 and superadmin_id = $2",
      [ids.org, ids.superadmin]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: REASON, ended_at: null });
    ids.session = rows[0].id;
    await page.close();
  }, 60_000);

  it("a reply while viewing is refused with the friendly message, and nothing is stored", async () => {
    const page = await team.newPage();
    await page.goto(`${APP}/messages/${ids.thread}`);
    await page.getByText("Why does the invoice show two lines?").first().waitFor();
    await page.getByTestId("view-as-banner").waitFor();
    await page.getByLabel("Write a message").fill("This should never be sent");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText("Read only while viewing as this client. Nothing was changed.").waitFor();
    await shot(page, "view-as-read-only-dark");
    const { rows } = await db.query("select count(*)::int as n from public.messages where body = 'This should never be sent'");
    expect(rows[0].n).toBe(0);
    await page.close();
  }, 60_000);

  it("team pages wait while viewing, and End now ends the session", async () => {
    const page = await team.newPage();
    await page.goto(`${APP}/team/audit`);
    expect(path(page)).toBe("/home");

    // Pages opened while viewing are logged.
    const { rows: pages } = await db.query(
      "select count(*)::int as n from public.audit_log where action = 'view_as.page' and org_id = $1", [ids.org]);
    expect(pages[0].n).toBeGreaterThan(0);

    await page.getByTestId("view-as-banner").getByRole("button", { name: "End now" }).click();
    await page.waitForURL("**/team/view-as?ended=1");
    await page.getByText("The view-as session has ended.").waitFor();
    expect(await page.getByTestId("view-as-banner").count()).toBe(0);
    const { rows } = await db.query("select ended_at from public.impersonation_sessions where id = $1", [ids.session]);
    expect(rows[0].ended_at).not.toBeNull();

    // The client's pages are no longer open to the superadmin.
    await page.goto(`${APP}/home`);
    expect(path(page)).toBe("/team");
    await page.close();
  }, 60_000);

  it("the audit log lists the view-as start, and the CSV export is recorded", async () => {
    const page = await team.newPage();
    await page.goto(`${APP}/team/audit?org=${ids.org}`);
    await page.getByRole("heading", { name: "Audit log" }).waitFor();
    const entry = page.locator("details").filter({ hasText: "View as client started" }).first();
    await entry.waitFor();
    await expect(entry.textContent()).resolves.toContain(companyName);
    await entry.locator("summary").click();
    await entry.getByText("What changed").waitFor();
    await expect(entry.textContent()).resolves.toContain(REASON);
    await shotBothThemes(page, "audit-log");

    // The quick filter for view-as sessions keeps the company filter.
    await page.getByRole("link", { name: "View-as sessions" }).click();
    await page.waitForURL(/action=view_as/);
    await page.getByText("View as client ended").first().waitFor();

    // Export: a CSV file with the entries, and an audit entry for the export itself.
    const response = await page.request.post(`${APP}/team/audit/export`, { form: { org: ids.org } });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/csv");
    const csv = await response.text();
    expect(csv).toContain("view_as.start");
    expect(csv).toContain(companyName);
    const { rows } = await db.query(
      "select details from public.audit_log where action = 'audit.export' and actor_id = $1", [ids.superadmin]);
    expect(rows).toHaveLength(1);
    expect(rows[0].details.filters.org).toBe(ids.org);
    await page.close();
  }, 60_000);

  it("company A's Owner sees the session on the access page", async () => {
    for (const theme of ["dark", "light"] as const) {
      const context = await newContext(theme);
      const page = await context.newPage();
      await signInWithPassword(page, ownerEmail);
      await page.waitForURL(`${APP}/home`);
      await page.goto(`${APP}/account/access`);
      const sessions = page.getByTestId("access-sessions");
      await sessions.waitFor();
      await expect(sessions.textContent()).resolves.toContain("E2E Viewing Superadmin viewed your portal");
      await expect(sessions.textContent()).resolves.toContain(REASON);
      await shot(page, `access-page-${theme}`);
      await context.close();
    }
  }, 60_000);
});
