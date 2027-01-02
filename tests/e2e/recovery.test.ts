// End-to-end proof of two-factor recovery codes, in a real browser
// (Chromium via Playwright), against a full Supabase stack and the running portal.
//
// What it proves:
//   * setting up an authenticator app shows 10 recovery codes once (with copy
//     and download), and only scrypt fingerprints are stored;
//   * a team member who lost their app signs in with a password, uses a
//     recovery code, and lands on the required "set up two-factor" screen
//     (their old app is removed; they never get two-factor strength from the
//     code itself);
//   * the used code, and the old set after a new app is set up, no longer work;
//   * tries are limited (5 per 15 minutes);
//   * a new set from the security page needs a fresh authenticator code;
//   * a client using a recovery code lands on Account security, ready to add
//     a new app;
//   * each use and each new set is in the audit log, and a security alert is
//     written for each.
//
// Skipped unless E2E_SUPABASE_URL is set; how to run it: tests/e2e/auth-flow.test.ts.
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

// Playwright is preinstalled on the machine, not a project dependency.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

// Authenticator-app codes (RFC 6238 TOTP), as a phone app computes them.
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
// Codes are single-use per 30-second window: wait for a fresh window when needed.
async function freshCode(secret: string, usedStep: number) {
  while (timeStep() <= usedStep) await new Promise((r) => setTimeout(r, 500));
  return { code: totp(secret), step: timeStep() };
}

describe.skipIf(!SUPABASE_URL)("two-factor recovery codes, end to end", () => {
  const run = Date.now();
  const staffEmail = `e2e-recovery-staff-${run}@example.test`;
  const clientEmail = `e2e-recovery-client-${run}@example.test`;
  const ids = { staff: "", client: "" };
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let page: Page; // the team member's browser tab, kept between steps
  let secret = "";
  let lastStep = 0;
  let firstSet: string[] = [];

  const path = (p: Page) => new URL(p.url()).pathname;
  // On failure, print where the browser is and what it shows (CI log only).
  async function where(p: Page) {
    return `${p.url()}\n${(await p.locator("main").innerText().catch(() => "")).slice(0, 600)}`;
  }
  async function waitForPath(p: Page, pattern: string) {
    try {
      await p.waitForURL(pattern, { timeout: 15_000 });
    } catch (e) {
      throw new Error(`Expected ${pattern}, got:\n${await where(p)}\n${(e as Error).message}`);
    }
  }
  async function signIn(p: Page, email: string) {
    await p.goto(`${APP}/sign-in`);
    await p.getByLabel("Email").fill(email);
    await p.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  async function signOut(p: Page) {
    await p.getByRole("button", { name: "Sign out" }).first().click();
    await waitForPath(p, "**/sign-in");
  }
  // In the team portal, "Log out" sits in the menu behind the round picture.
  async function logOutOfTeam(p: Page) {
    await p.getByRole("button", { name: "Your menu" }).click();
    await p.getByRole("button", { name: "Log out" }).click();
    await waitForPath(p, "**/sign-in");
  }
  // Sets up an authenticator app on the page in front of us; returns its key.
  async function setUpApp(p: Page) {
    const box = p.getByTestId("totp-secret");
    await box.waitFor();
    const key = (await box.getAttribute("data-secret"))!;
    lastStep = timeStep();
    await p.getByLabel("6-digit code").fill(totp(key, lastStep));
    await p.getByRole("button", { name: "Turn on two-factor" }).click();
    return key;
  }
  // Reads the 10 codes from the "your recovery codes" screen.
  async function readCodes(p: Page): Promise<string[]> {
    await waitForPath(p, "**/account/recovery-codes**");
    const list = p.getByTestId("recovery-codes");
    await list.waitFor();
    return list.locator("li").evaluateAll((items: Element[]) => items.map((li) => li.getAttribute("data-code") ?? ""));
  }
  async function tryRecoveryCode(p: Page, code: string) {
    // Wait until the previous try has finished (the button reads "Use recovery
    // code" again): React clears the form when a try finishes, which would
    // wipe a code typed while the last one was still being checked.
    await p.getByRole("button", { name: "Use recovery code" }).and(p.locator(":enabled")).waitFor();
    await p.getByLabel("Recovery code").fill(code);
    await p.getByRole("button", { name: "Use recovery code" }).click();
  }
  // Lands on `target` after a recovery code. If Supabase signed the person
  // out everywhere (its documented behaviour), sign in again first.
  async function afterRecovery(p: Page, email: string, target: string) {
    await p.waitForURL((u: URL) => u.pathname === target || u.pathname === "/sign-in", { timeout: 15_000 })
      .catch(async (e: Error) => { throw new Error(`After recovery:\n${await where(p)}\n${e.message}`); });
    if (path(p) === "/sign-in") {
      await p.getByText(/Recovery code accepted/).waitFor();
      await signIn(p, email);
      // Clients start at home after signing in; the notice told them where to go.
      await p.waitForURL((u: URL) => u.pathname !== "/sign-in", { timeout: 15_000 });
      if (path(p) !== target) await p.goto(`${APP}${target}`);
    }
    await waitForPath(p, `**${target}**`);
  }
  const auditCount = async (userId: string, action: string) =>
    (await db.query("select count(*)::int as n from public.audit_log where actor_id = $1 and action = $2", [userId, action])).rows[0].n as number;
  // The alert is sent after the response (best effort), so allow a moment.
  async function alertCount(userId: string, expected: number) {
    let n = 0;
    for (let i = 0; i < 40; i++) {
      n = (await db.query("select count(*)::int as n from public.notifications where user_id = $1 and kind = 'security'", [userId])).rows[0].n;
      if (n >= expected) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    return n;
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    for (const [key, email] of [["staff", staffEmail], ["client", clientEmail]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      ids[key] = data.user.id;
    }
    await db.query(
      "insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'E2E Recovery Manager')",
      [ids.staff, staffEmail],
    );
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    page = await context.newPage();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await db?.query("delete from public.staff_members where user_id = $1", [ids.staff]).catch(() => {});
    for (const id of Object.values(ids)) if (id) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("shows 10 codes once after the authenticator app is set up, and stores only fingerprints", async () => {
    await signIn(page, staffEmail);
    await waitForPath(page, "**/team/setup-2fa");
    secret = await setUpApp(page);
    firstSet = await readCodes(page);
    expect(firstSet).toHaveLength(10);
    for (const code of firstSet) expect(code).toMatch(/^[0-9a-z]{4}-[0-9a-z]{4}$/);
    // Copy and download are offered.
    await page.getByRole("button", { name: "Copy codes" }).waitFor();
    expect(await page.getByRole("link", { name: "Download .txt" }).getAttribute("download")).toBe("miodio-recovery-codes.txt");
    await savePicture(page, { path: join(SHOTS, "recovery-codes-dark.png"), fullPage: true });

    const stored = (await db.query("select code_hash from private.recovery_codes where user_id = $1", [ids.staff])).rows;
    expect(stored).toHaveLength(10);
    for (const { code_hash } of stored) {
      expect(code_hash).toMatch(/^scrypt\$/);
      for (const code of firstSet) expect(code_hash).not.toContain(code.replace("-", ""));
    }
    expect(await auditCount(ids.staff, "recovery_codes.issued")).toBe(1);

    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await waitForPath(page, `${APP}/team`);
    // Shown once: opening the page again does not show them (or make new ones).
    await page.goto(`${APP}/account/recovery-codes`);
    await page.getByText(/already shown once/).waitFor();
    expect(await page.getByTestId("recovery-codes").count()).toBe(0);
  }, 90_000);

  it("a team member who lost their app uses a code and must set up a new app", async () => {
    await page.goto(`${APP}/team`);
    await logOutOfTeam(page);
    await signIn(page, staffEmail);
    await waitForPath(page, "**/team/verify-2fa");
    await page.getByRole("button", { name: "Lost your phone or key? Use a recovery code" }).click();

    // A made-up code is refused.
    await tryRecoveryCode(page, "aaaa-aaaa");
    await page.getByText(/That recovery code didn.t work/).waitFor();
    expect(path(page)).toBe("/team/verify-2fa");

    // A real one (typed in capitals) works, and leads to setting up a new app.
    await tryRecoveryCode(page, firstSet[0].toUpperCase());
    await afterRecovery(page, staffEmail, "/team/setup-2fa");
    // Still no team pages: the code does not give two-factor strength.
    await page.goto(`${APP}/team`);
    expect(path(page)).toBe("/team/setup-2fa");

    const used = (await db.query("select count(*)::int as n from private.recovery_codes where user_id = $1 and used_at is not null", [ids.staff])).rows[0].n;
    expect(used).toBe(1);
    const apps = (await db.query("select count(*)::int as n from auth.mfa_factors where user_id = $1 and status = 'verified'", [ids.staff])).rows[0].n;
    expect(apps).toBe(0);
    expect(await auditCount(ids.staff, "recovery_codes.used")).toBe(1);
    expect(await alertCount(ids.staff, 1)).toBeGreaterThanOrEqual(1);
  }, 90_000);

  it("after a new app, the used code and the old set no longer work, and tries are limited", async () => {
    await page.goto(`${APP}/team/setup-2fa`);
    secret = await setUpApp(page);
    const secondSet = await readCodes(page);
    expect(secondSet.some((c) => firstSet.includes(c))).toBe(false);
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await waitForPath(page, `${APP}/team`);

    await logOutOfTeam(page);
    await signIn(page, staffEmail);
    await waitForPath(page, "**/team/verify-2fa");
    await page.getByRole("button", { name: "Lost your phone or key? Use a recovery code" }).click();
    // Tries so far in this 15 minutes: 2. Two more: the used code, then an unused one from the replaced set.
    await tryRecoveryCode(page, firstSet[0]);
    await page.getByText(/That recovery code didn.t work/).waitFor();
    await tryRecoveryCode(page, firstSet[1]);
    await page.getByText(/That recovery code didn.t work/).waitFor();
    // The 5th try is still checked; the 6th is refused even with a valid code.
    await tryRecoveryCode(page, "bbbb-bbbb");
    await page.getByText(/That recovery code didn.t work/).waitFor();
    await tryRecoveryCode(page, secondSet[0]);
    await page.getByText(/Too many tries/).waitFor();
    expect(path(page)).toBe("/team/verify-2fa");
    const unused = (await db.query("select count(*)::int as n from private.recovery_codes where user_id = $1 and used_at is null", [ids.staff])).rows[0].n;
    expect(unused).toBe(10);

    // The authenticator app still works.
    await page.getByRole("button", { name: "Use my authenticator app instead" }).click();
    const { code, step } = await freshCode(secret, lastStep);
    lastStep = step;
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await waitForPath(page, `${APP}/team`);
  }, 120_000);

  it("a new set from the security page needs a fresh code, and replaces the old one", async () => {
    await page.goto(`${APP}/account/security`);
    await expect(page.getByTestId("recovery-status").innerText()).resolves.toMatch(/10 of 10 codes left/);
    await page.getByRole("button", { name: "Make new codes" }).click();
    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Make new codes" }).click();
    await page.getByText(/That code didn.t work/).waitFor();

    const { code, step } = await freshCode(secret, lastStep);
    lastStep = step;
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Make new codes" }).click();
    const list = page.getByTestId("recovery-codes");
    await list.waitFor();
    expect(await list.locator("li").count()).toBe(10);
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await waitForPath(page, "**/account/security?done=codes");
    await page.getByText(/New recovery codes saved/).waitFor();
    expect(await auditCount(ids.staff, "recovery_codes.regenerated")).toBe(2); // the new app's set, then this one
    expect(await alertCount(ids.staff, 2)).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it("a client who uses a code lands on Account security, ready to add a new app", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
    const p = await context.newPage();
    await signIn(p, clientEmail);
    await waitForPath(p, `${APP}/home`);
    await p.goto(`${APP}/account/security`);
    await p.getByRole("link", { name: "Add an authenticator app" }).click();
    await p.getByRole("button", { name: "Continue" }).click(); // the name can stay empty
    await setUpApp(p);
    const codes = await readCodes(p);
    await p.getByRole("button", { name: "I've saved my codes" }).click();
    await waitForPath(p, "**/account/security?done=app");

    await signOut(p);
    await signIn(p, clientEmail);
    await waitForPath(p, "**/account/verify-2fa");
    await p.getByRole("button", { name: "Lost your phone or key? Use a recovery code" }).click();
    await tryRecoveryCode(p, codes[3]);
    await afterRecovery(p, clientEmail, "/account/security");
    if (new URL(p.url()).searchParams.get("done") === "recovered") {
      await p.getByText(/Recovery code accepted/).waitFor();
      await p.getByLabel("Name (optional)").waitFor(); // the "add an app" box is already open
    }
    await savePicture(p, { path: join(SHOTS, "recovery-client-dark.png"), fullPage: true });
    // The used code does not open anything again: there is no app to recover.
    expect(await auditCount(ids.client, "recovery_codes.used")).toBe(1);
    await context.close();
  }, 120_000);
});
