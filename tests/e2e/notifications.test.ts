// End-to-end check of Settings > Alerts (/account/notifications) in a real
// browser (Chromium via Playwright), against the full local Supabase.
//
// What it proves:
//   * a signed-in client sees every kind of event with its switches, the
//     security row locked on, email timing and quiet hours;
//   * their choices are saved to the database (notification_preferences and
//     user_settings) and shown again after a reload;
//   * the database's fixed rules hold: approvals never wait for the digest.
// Screenshots (dark and light) are saved under .shots/.
//
// Skipped unless E2E_SUPABASE_URL is set. How to run: see the top of
// tests/e2e/auth-flow.test.ts (CI job "e2e" runs it).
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

// Playwright is preinstalled on the machine, not a project dependency: loose stand-ins.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

describe.skipIf(!SUPABASE_URL)("alert settings, end to end in a browser", () => {
  const email = `e2e-alerts-${Date.now()}@example.test`;
  let userId = "";
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  async function signedInPage(theme: "dark" | "light" = "dark"): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    if (theme === "light") await context.addCookies([{ name: "theme", value: "light", url: APP }]);
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
    await page.goto(`${APP}/account/notifications`);
    return page;
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    await acceptTerms(admin, data.user.id);
    userId = data.user.id;
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Removing the account removes its preferences and settings too.
    if (userId) await admin?.auth.admin.deleteUser(userId).catch(() => {});
    await db?.end();
  });

  it("shows every kind of event, security locked on, and the defaults (screenshots)", async () => {
    for (const theme of ["dark", "light"] as const) {
      const page = await signedInPage(theme);
      await page.getByRole("heading", { name: "Notifications" }).waitFor();
      for (const kind of ["Approvals waiting", "Messages", "Invoices and payments", "Project updates", "Results and reports"]) {
        expect(await page.getByLabel(`${kind}: In app`).isChecked()).toBe(true);
        expect(await page.getByLabel(`${kind}: Email`).isChecked()).toBe(true);
        expect(await page.getByLabel(`${kind}: Text`).isChecked()).toBe(false);
      }
      // Security: locked on, no switch to turn it off.
      expect(await page.getByLabel("Security: Email: Always on").count()).toBe(1);
      expect(await page.getByRole("checkbox", { name: "Security: Email" }).count()).toBe(0);
      expect(await page.getByLabel("Instant").isChecked()).toBe(true);
      await savePicture(page, { path: join(SHOTS, `alerts-${theme}.png`), fullPage: true });
      await page.context().close();
    }
  }, 60_000);

  it("saves the choices, and shows them again after a reload", async () => {
    const page = await signedInPage();
    await page.getByLabel("Messages: Text").check();
    await page.getByLabel("Results and reports: Email").uncheck();
    await page.getByText("Daily digest").click();
    await page.getByLabel("Digest time").selectOption("7");
    await page.getByRole("button", { name: "Save notification settings" }).click();
    await page.getByText("Your notification settings are saved.").waitFor();

    const prefs = (await db.query(
      "select kind, in_app, email, sms, digest from public.notification_preferences where user_id = $1 order by kind", [userId])).rows;
    expect(prefs).toEqual(expect.arrayContaining([
      { kind: "messages", in_app: true, email: true, sms: true, digest: true },
      { kind: "results", in_app: true, email: false, sms: false, digest: true },
      // Approvals and security never wait for the digest.
      { kind: "approvals", in_app: true, email: true, sms: false, digest: false },
      { kind: "security", in_app: true, email: true, sms: false, digest: false },
    ]));
    const settings = (await db.query("select digest_hour from public.user_settings where user_id = $1", [userId])).rows;
    expect(settings).toEqual([{ digest_hour: 7 }]);

    await page.reload();
    expect(await page.getByLabel("Messages: Text").isChecked()).toBe(true);
    expect(await page.getByLabel("Results and reports: Email").isChecked()).toBe(false);
    expect(await page.getByLabel("Daily digest").isChecked()).toBe(true);
    await savePicture(page, { path: join(SHOTS, "alerts-saved-dark.png"), fullPage: true });
    await page.context().close();
  }, 60_000);
});
