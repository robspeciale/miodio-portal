// End-to-end check of the team portal's menus, in a real browser (Chromium
// via Playwright), against a full local Supabase and the running portal.
//
// What it proves:
//   * the side menu folds to a strip of icons with the pin, opens over the
//     page on hover and with the Tab key, and closes again; the choice is
//     still there after a reload;
//   * the menu behind the round picture opens, closes with Escape and with a
//     click outside, switches the theme, and leads to the moved pages;
//   * Audit log and Data retention are tabs of the Settings page;
//   * a new name and photo on the Profile page show at the top of the page;
//   * on a phone nothing is wider than the screen, and the menu slides in.
// It saves screenshots under .shots/.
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

describe.skipIf(!SUPABASE_URL)("team menus, end to end in a browser", () => {
  const email = `e2e-menu-${Date.now()}@example.test`;
  let userId = "";
  let db: Client;
  let browser: Browser;
  let state: unknown; // the signed-in browser, reused by every test
  const problems: string[] = []; // errors the pages wrote to the browser's console

  async function newPage({ width = 1440, height = 900, theme = "dark" } = {}): Promise<Page> {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: theme, storageState: state });
    await context.addCookies([{ name: "theme", value: theme, url: APP }]);
    const page = await context.newPage();
    page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") problems.push(m.text()); });
    page.on("pageerror", (e: Error) => problems.push(e.message));
    return page;
  }
  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `menu-${name}.png`) });
  // How wide the room for the menu is, and how wide the menu itself is.
  const widths = (page: Page) => page.evaluate(() => {
    const room = document.getElementById("team-menu")!;
    return [room, room.firstElementChild!].map((el) => Math.round(el.getBoundingClientRect().width));
  });
  // Waits until the menu has finished moving to these widths.
  const settle = (page: Page, room: number, menu: number) => page.waitForFunction(([r, m]: number[]) => {
    const el = document.getElementById("team-menu")!;
    return Math.round(el.getBoundingClientRect().width) === r && Math.round(el.firstElementChild!.getBoundingClientRect().width) === m;
  }, [room, menu]);
  const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const you = (page: Page) => page.getByRole("button", { name: "Your menu" });

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    const admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    await acceptTerms(admin, data.user.id);
    userId = data.user.id;
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'superadmin', $2, 'Robin Vale')", [userId, email]);

    // Sign in and set up the authenticator app (team accounts must).
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL("**/team/setup-2fa");
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    await page.getByLabel("6-digit code").fill(totp((await secretBox.getAttribute("data-secret"))!));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await saveRecoveryCodes(page);
    await page.waitForURL(`${APP}/team`);
    state = await context.storageState();
    await context.close();
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (userId) {
      // The team row goes; the sign-in stays switched off (the audit log names it).
      await db.query("update public.staff_members set active = false where user_id = $1", [userId]).catch(() => {});
    }
    await db?.end();
  });

  it("the pin folds the menu; hover and Tab open it over the page; the choice is remembered", async () => {
    const page = await newPage();
    await page.goto(`${APP}/team/leads`);
    await page.getByRole("button", { name: "Collapse menu" }).waitFor();
    expect(await widths(page)).toEqual([248, 248]);
    await shot(page, "pinned");
    // Everything fits at this height: no hidden rows, so no fade.
    expect(await page.getByRole("navigation", { name: "Team menu" }).getAttribute("data-more")).toBe("none");

    // Fold it. The mouse goes to the page, so nothing holds the menu open.
    await page.getByRole("button", { name: "Collapse menu" }).click();
    await page.mouse.move(900, 600);
    await settle(page, 68, 68);
    await shot(page, "rail");

    // Hover: the menu opens over the page; the page itself does not move.
    await page.mouse.move(30, 300);
    await settle(page, 68, 248);
    await shot(page, "peek");
    await page.mouse.move(900, 600);
    await settle(page, 68, 68);

    // The Tab key opens it too, and Escape folds it away.
    await page.keyboard.press("Tab");
    await settle(page, 68, 248);
    await page.keyboard.press("Escape");
    await settle(page, 68, 68);

    // Remembered after a reload, and already folded in the page the server sends.
    const html = await (await page.request.get(`${APP}/team/leads`)).text();
    expect(html).toContain('data-state="rail"');
    await page.reload();
    await settle(page, 68, 68);

    // Pinning it puts it back beside the page.
    await page.mouse.move(30, 300);
    await settle(page, 68, 248);
    await page.getByRole("button", { name: "Keep menu open" }).click();
    await settle(page, 248, 248);
    await page.context().close();
  }, 60_000);

  it("a short window scrolls the list without a scroll bar and shows a fade", async () => {
    const page = await newPage({ width: 1366, height: 560 });
    await page.goto(`${APP}/team`);
    const nav = page.getByRole("navigation", { name: "Team menu" });
    await page.waitForFunction(() => document.querySelector("nav[data-more=down]"));
    await shot(page, "short");
    expect(await nav.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(0); // a scroll bar would take room
    await nav.evaluate((el: HTMLElement) => el.scrollTo(0, 9999));
    await page.waitForFunction(() => document.querySelector("nav[data-more=up]"));
    await page.context().close();
  }, 60_000);

  it("the menu behind the round picture opens, closes, switches the theme and leads to its pages", async () => {
    const page = await newPage();
    await page.goto(`${APP}/team`);
    await you(page).click();
    const menu = page.locator("#user-menu");
    await menu.waitFor();
    for (const name of ["Profile", "Settings", "Team settings", "Notification settings", "Language", "View as client"]) {
      expect(await menu.getByRole("link", { name, exact: name !== "Language" }).count(), name).toBe(1);
    }
    await shot(page, "avatar-dark");
    await menu.getByRole("radio", { name: "Light" }).click();
    expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
    await shot(page, "avatar-light");

    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    await you(page).click();
    await page.mouse.click(700, 700);
    await menu.waitFor({ state: "detached" });

    // Settings, and its tabs.
    await you(page).click();
    await menu.getByRole("link", { name: "Settings", exact: true }).click();
    await page.waitForURL("**/account/security");
    await menu.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "Sign-in and security" }).waitFor();
    await shot(page, "settings");
    const tabs = page.getByRole("navigation", { name: "Settings tabs" });
    await tabs.getByRole("link", { name: "Audit log" }).click();
    await page.waitForURL("**/team/audit");
    await page.getByRole("heading", { name: "Audit log" }).waitFor();
    await shot(page, "audit");
    await tabs.getByRole("link", { name: "Data retention" }).click();
    await page.waitForURL("**/team/data-retention");
    await page.getByRole("heading", { name: "Data retention", exact: true }).waitFor();
    await shot(page, "retention");

    // The quick search still finds a page that left the side menu.
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox", { name: "Search pages" }).fill("language");
    await shot(page, "search");
    await page.keyboard.press("Enter");
    await page.waitForURL("**/account/language");
    await shot(page, "language");
    await page.context().close();
  }, 90_000);

  it("the bell opens the team's notifications, on computers and phones", async () => {
    await db.query(`insert into public.notifications (user_id, kind, title, body, link) values
      ($1, 'messages', 'New message from Cedar Dental', 'Open the workspace to read it.', '/team/clients'),
      ($1, 'approvals', 'Cedar Dental approved an item', 'Open the workspace to see it.', '/team/clients')`, [userId]);
    for (const width of [1440, 390]) {
      const page = await newPage({ width, height: 844 });
      await page.goto(`${APP}/team`);
      await page.getByTestId("alert-bell").click();
      await page.getByTestId("alert-panel-item").first().waitFor();
      const box = await page.getByTestId("alert-panel").boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await shot(page, `bell-${width}`);
      await page.getByRole("link", { name: "View all" }).click();
      await page.waitForURL("**/team/alerts");
      await page.getByTestId("alert-item").first().waitFor();
      expect(await fits(page)).toBe(true);
      await shot(page, `notifications-${width}`);
      await page.context().close();
    }
  }, 60_000);

  it("a new name and photo show at the top of the page", async () => {
    const page = await newPage();
    await page.goto(`${APP}/account/profile`);
    await page.getByLabel("Name", { exact: true }).fill("Robin Valentine");
    // Any picture will do: the portal's own app icon.
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Choose a photo" }).click(),
    ]);
    await chooser.setFiles(join(__dirname, "../../public/brand/logo-dark-600.png"));
    await page.getByRole("button", { name: "Use this photo" }).click();
    await page.getByRole("button", { name: "Remove photo" }).waitFor();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Your profile is saved.").waitFor();
    await you(page).locator("img").waitFor();
    await you(page).click();
    await page.locator("#user-menu").getByText("Robin Valentine").waitFor();
    await shot(page, "profile");
    const saved = (await db.query("select s.full_name, length(p.photo) as n from public.staff_members s join public.profile_photos p using (user_id) where user_id = $1", [userId])).rows[0];
    expect(saved.full_name).toBe("Robin Valentine");
    expect(saved.n).toBeLessThan(90_000);

    // Take the photo away again: the initials come back.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Remove photo" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await you(page).getByText("RV").waitFor();
    await page.context().close();
  }, 60_000);

  it("the System theme keeps following the device after the menu is closed", async () => {
    const page = await newPage({ width: 1440, height: 900, theme: "dark" });
    await page.goto(`${APP}/team`);
    const shown = () => page.locator("html").getAttribute("data-theme");
    await page.emulateMedia({ colorScheme: "dark" });
    await you(page).click();
    await page.getByRole("radio", { name: "System" }).click();
    await page.keyboard.press("Escape");
    // The device switches to light mode while the menu is shut.
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(shown, { timeout: 5_000 }).toBe("light");
    // With a fixed choice, the device no longer matters.
    await you(page).click();
    await page.getByRole("radio", { name: "Dark" }).click();
    await page.keyboard.press("Escape");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(200);
    expect(await shown()).toBe("dark");
    await page.context().close();
  }, 60_000);

  it("on a phone everything fits, the menu slides in, and the round picture has the rest", async () => {
    for (const theme of ["dark", "light"]) {
      const page = await newPage({ width: 390, height: 844, theme });
      for (const p of ["/team", "/team/audit", "/team/data-retention", "/account/security", "/account/profile", "/account/language", "/account/notifications"]) {
        await page.goto(`${APP}${p}`);
        await you(page).waitFor();
        expect(await fits(page), p).toBe(true);
      }
      await page.goto(`${APP}/team`);
      await page.getByRole("button", { name: "Open menu" }).click();
      await page.waitForTimeout(300); // the panel slides for 0.2 seconds
      await shot(page, `phone-side-${theme}`);
      await page.getByRole("navigation", { name: "Team menu" }).getByRole("link", { name: "Leads" }).click();
      await page.waitForURL("**/team/leads");
      await you(page).click();
      await page.locator("#user-menu").waitFor();
      await shot(page, `phone-avatar-${theme}`);
      await page.getByRole("button", { name: "Your menu" }).click();
      await page.goto(`${APP}/account/security`);
      await shot(page, `phone-settings-${theme}`);
      await page.context().close();
    }
  }, 120_000);

  it("the pages wrote no errors to the console", () => {
    expect(problems).toEqual([]);
  });
});
