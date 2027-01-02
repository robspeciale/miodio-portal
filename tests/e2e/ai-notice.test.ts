// End-to-end proof of the AI notice and the chat clean-up, in a real browser
// (Chromium via Playwright), against a full local Supabase and the running
// portal. What it proves:
//   * Messages: with the AI assistant on, a client first sees the notice, in
//     English or Spanish, and no message box;
//   * "Not now" gives the normal box for the team, and nothing is agreed;
//   * "Start chat" saves who agreed and to which wording, and the label
//     "AI assistant. Chat is saved." stays;
//   * New work: a colleague who has not agreed gets the plain form instead of
//     the AI interview;
//   * Data retention: a superadmin sees how many website chats would go
//     before switching the clean-up on, and can switch it off again.
// Screenshots go to .shots/.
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

describe.skipIf(!SUPABASE_URL)("the AI notice and the chat clean-up, end to end in a browser", () => {
  const run = Date.now();
  // Unique emails, so this file never collides with the other browser tests.
  const emails = { owner: `e2e-notice-owner-${run}@example.test`, member: `e2e-notice-member-${run}@example.test`, superadmin: `e2e-notice-super-${run}@example.test` };
  const ids = { owner: "", member: "", superadmin: "", org: "", thread: "" };
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `${name}.png`), fullPage: true });
  async function signIn(email: string, size = { width: 1440, height: 900 }): Promise<Page> {
    const context = await browser.newContext({ viewport: size, deviceScaleFactor: 2, colorScheme: "dark" });
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    return page;
  }
  const agreements = async () => (await db.query(
    "select user_id::text as who, version from public.ai_notice_agreements where user_id = any($1)", [[ids.owner, ids.member]])).rows;

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    for (const key of ["owner", "member", "superadmin"] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email: emails[key], password: PASSWORD, email_confirm: true });
      if (error) throw error;
      ids[key] = data.user.id;
    }
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'superadmin', $2, 'E2E Notice Superadmin')",
      [ids.superadmin, emails.superadmin]);
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
    ids.org = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`E2E Notice ${run}`]);
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'member')", [ids.org, ids.owner, ids.member]);
    // A conversation where the AI assistant is on (the default).
    ids.thread = await one("insert into public.threads (org_id, subject, created_by) values ($1, 'Starter build', $2) returning id", [ids.org, ids.owner]);
    await db.query(
      `insert into public.messages (org_id, thread_id, author_id, kind, body, created_at) values
         ($1, $2, $3, 'client', 'When will the review bot go live?', now() - interval '3 hours'),
         ($1, $2, null, 'staff', 'It is waiting on your approval.', now() - interval '2 hours')`, [ids.org, ids.thread, ids.owner]);
    // A team reply pauses the assistant; switch it back on, as the team can.
    await db.query("update public.threads set assistant_on = true where id = $1", [ids.thread]);
    // Two old website chats: one with no contact details, one with an email address in it.
    const said = (text: string) => JSON.stringify([{ role: "user", text, at: "2026-01-01T10:00:00Z" }]);
    await db.query(`insert into public.intake_sessions (referral_code, transcript, last_activity_at) values
      ($1, $2, now() - interval '95 days'), ($1, $3, now() - interval '95 days')`,
      [`e2e-notice-${run}`, said("We lose calls every week"), said("I am at pat@shop.example")]);
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup, as in the other browser tests.
    await db?.query("delete from public.intake_sessions where referral_code = $1", [`e2e-notice-${run}`]).catch(() => {});
    if (ids.org) {
      await db?.query("begin");
      await db?.query("set local app.retention_delete = 'on'");
      await db?.query("delete from public.organizations where id = $1", [ids.org]).catch(() => {});
      await db?.query("commit").catch(() => {});
    }
    await db?.query("delete from public.staff_members where user_id = $1", [ids.superadmin]).catch(() => {});
    for (const id of [ids.owner, ids.member, ids.superadmin]) if (id) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("Messages: the notice first; \"Not now\" writes to the team; \"Start chat\" is saved", async () => {
    const page = await signIn(emails.owner);
    await page.waitForURL(`${APP}/home`);
    await page.goto(`${APP}/messages/${ids.thread}`);
    const notice = page.getByTestId("ai-notice");
    await notice.getByText("You are chatting with MioDio's AI assistant, not a person.").waitFor();
    expect(await page.getByLabel("Write a message").count()).toBe(0);
    await shot(page, "ai-notice-messages-en");
    await notice.getByRole("button", { name: "Español" }).click();
    await notice.getByRole("button", { name: "Iniciar chat" }).waitFor();
    await shot(page, "ai-notice-messages-es");

    await notice.getByRole("button", { name: "Ahora no" }).click();
    await page.getByLabel("Write a message").waitFor();
    await shot(page, "ai-notice-messages-not-now");
    expect(await agreements()).toEqual([]);

    await page.getByRole("button", { name: "Use the AI assistant" }).click();
    await notice.getByRole("button", { name: "Iniciar chat" }).click();
    await page.getByLabel("Write a message").waitFor();
    expect(await notice.count()).toBe(0);
    await page.getByTestId("ai-label").getByText("AI assistant. Chat is saved.").waitFor();
    expect(await agreements()).toEqual([{ who: ids.owner, version: "2027-01-03-es" }]);
    await shot(page, "ai-notice-messages-agreed");
    await page.context().close();
  }, 60_000);

  it("New work: without agreement, the plain form and no AI interview (phone)", async () => {
    const page = await signIn(emails.member, { width: 390, height: 844 });
    await page.waitForURL(`${APP}/home`);
    await page.goto(`${APP}/new-work`);
    const notice = page.getByTestId("ai-notice");
    await notice.waitFor();
    await shot(page, "ai-notice-new-work-phone");
    await notice.getByRole("button", { name: "Not now" }).click();
    await page.getByLabel("What would you like us to build or automate?").fill("Copy orders into a sheet");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.getByText("Here are our questions as a short form.").waitFor();
    await shot(page, "ai-notice-new-work-form-phone");
    const { rows } = await db.query("select mode, ai_conversation_id from public.new_work_requests where org_id = $1", [ids.org]);
    expect(rows).toEqual([{ mode: "form", ai_conversation_id: null }]);
    expect((await agreements()).map((a) => a.who)).not.toContain(ids.member);
    await page.context().close();
  }, 60_000);

  it("Data retention: shows the count before the clean-up is switched on, and switches it off again", async () => {
    const page = await signIn(emails.superadmin);
    await page.waitForURL("**/team/setup-2fa");
    const secret = (await page.getByTestId("totp-secret").getAttribute("data-secret"))!;
    await page.getByLabel("6-digit code").fill(totp(secret));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await saveRecoveryCodes(page);
    await page.waitForURL(`${APP}/team`);
    await page.goto(`${APP}/team/data-retention`);
    await page.getByTestId("chats-to-delete").getByText(/^[1-9]\d* chats? would be deleted in the next run\./).waitFor();
    await shot(page, "data-retention-chats");
    await page.getByRole("button", { name: "Turn on the clean-up" }).click();
    await page.getByText("The chat clean-up is on.").waitFor();
    await page.getByRole("button", { name: "Turn off the clean-up" }).click();
    await page.getByText("The chat clean-up is off.").waitFor();
    // MioDio's tax filing date for a year: saved, shown, then taken out again.
    const filings = page.locator("#filings");
    await filings.getByLabel("Tax year").fill("2019");
    // The date box is a button that opens a small calendar on today; Enter picks it.
    await filings.getByLabel("Filed on").click();
    await page.keyboard.press("Enter");
    await filings.getByRole("button", { name: "Save filing date" }).click();
    await page.getByTestId("tax-filing").getByText(/^2019 return filed [A-Z][a-z]{2} \d+, \d{4}$/).waitFor();
    await shot(page, "data-retention-filings");
    await page.getByRole("button", { name: "Remove the filing date for 2019" }).click();
    await expect.poll(() => page.getByTestId("tax-filing").count(), { timeout: 10_000 }).toBe(0);
    // Looking and switching deleted nothing.
    const { rows } = await db.query("select count(*)::int as n from public.intake_sessions where referral_code = $1", [`e2e-notice-${run}`]);
    expect(rows[0].n).toBe(2);
    await page.context().close();
  }, 60_000);
});
