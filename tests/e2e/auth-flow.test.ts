// End-to-end proof of the real sign-in, in a real browser (Chromium via Playwright),
// against the local Supabase stack and the running portal.
//
// What it proves:
//   * a team member signing in with a password is forced to set up two-factor,
//     cannot skip it, and reaches the team dashboard only after a valid code;
//   * on the next sign-in they must enter a code before the dashboard opens,
//     and a passkey sign-in does not replace that code;
//   * a client who tries /team is sent to their home;
//   * a client can sign in with an emailed link (read from Mailpit);
//   * an invite link lands on "set your password", then two-factor setup;
//   * someone with no password is offered (once) to add one after a link sign-in;
//   * any visitor can create an account (password or emailed links) and gets
//     a free lead account after confirming the email;
//   * a signed-in client can set a new password from Account > Security.
// It also saves screenshots under .shots/ for a visual check.
//
// Skipped unless E2E_SUPABASE_URL is set. To run it:
//   1. npx supabase start            (local stack with Mailpit; see supabase/config.jsonc)
//   2. npm run build && npx next start -p 3000
//   3. set -a; . ./.env.local; set +a
//      E2E_SUPABASE_URL=http://127.0.0.1:54321 npx vitest run tests/e2e
// Optional: E2E_APP_URL (default http://localhost:3000; passkeys need exactly
// this origin), E2E_DATABASE_URL, E2E_MAILPIT_URL.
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
const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://127.0.0.1:54324";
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
// Authenticator-app codes (RFC 6238 TOTP), computed here from the key the
// setup page shows, exactly as a phone app would.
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
// Codes are single-use per 30-second window: wait for a fresh window when needed.
async function freshCode(secret: string, usedStep: number) {
  while (timeStep() <= usedStep) await new Promise((r) => setTimeout(r, 500));
  return { code: totp(secret), step: timeStep() };
}

// After an authenticator app is set up, the portal shows the person's
// recovery codes once (src/app/account/recovery-codes); confirm they were saved.
async function saveRecoveryCodes(page: Page) {
  await page.waitForURL("**/account/recovery-codes**");
  await page.getByTestId("recovery-codes").waitFor();
  await page.getByRole("button", { name: "I've saved my codes" }).click();
}

// The newest email to an address, from Mailpit's API.
async function latestEmailHtml(to: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages } = (await res.json()) as { messages: { ID: string }[] };
    if (messages?.length) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${messages[0].ID}`)).json()) as { HTML: string };
      return msg.HTML;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No email arrived for ${to}`);
}
const firstLink = (html: string) => (html.match(/href="([^"]+)"/)?.[1] ?? "").replaceAll("&amp;", "&");

describe.skipIf(!SUPABASE_URL)("sign-in, end to end in a browser", () => {
  const run = Date.now();
  const staffEmail = `e2e-staff-${run}@example.test`;
  const clientEmail = `e2e-client-${run}@example.test`;
  const inviteEmail = `e2e-invite-${run}@example.test`;
  const userIds: string[] = [];
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let staff: BrowserContext; // the team member's browser, kept between steps
  let staffSecret = "";
  let lastStep = 0;

  // A browser window with a built-in virtual passkey device, in dark or light mode.
  async function newContext(theme: "dark" | "light" = "dark") {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
    if (theme === "light") await context.addCookies([{ name: "theme", value: "light", url: APP }]);
    return context;
  }
  async function addVirtualPasskeyDevice(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
    });
  }
  async function signInWithPassword(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  const path = (page: Page) => new URL(page.url()).pathname;
  // From the client home, "Sign out" sits in the account menu; the Security
  // page shows it directly.
  async function signOutViaSecurity(page: Page) {
    await page.goto(`${APP}/account/security`);
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/sign-in");
  }

  // In the team portal, "Log out" sits in the menu behind the round picture.
  async function logOutOfTeam(page: Page) {
    await page.getByRole("button", { name: "Your menu" }).click();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL("**/sign-in");
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    // A superadmin and a client. The team role is written straight into the
    // database, because the local stack has no REST API (PostgREST) running.
    for (const email of [staffEmail, clientEmail]) {
      // password_set: as if they chose this password in the portal, so no
      // "Add a password?" offer appears after an emailed-link sign-in.
      const { data, error } = await admin.auth.admin.createUser({
        email, password: PASSWORD, email_confirm: true, user_metadata: { password_set: true },
      });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      userIds.push(data.user.id);
    }
    await db.query(
      "insert into public.staff_members (user_id, role, email, full_name) values ($1, 'superadmin', $2, 'E2E Superadmin')",
      [userIds[0], staffEmail],
    );
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup of the test accounts.
    for (const id of userIds) {
      await db?.query("delete from public.staff_members where user_id = $1", [id]).catch(() => {});
      await admin?.auth.admin.deleteUser(id).catch(() => {});
    }
    await db?.end();
  });

  it("shows the sign-in page (screenshots in dark and light)", async () => {
    for (const theme of ["dark", "light"] as const) {
      const context = await newContext(theme);
      const page = await context.newPage();
      await page.goto(`${APP}/sign-in`);
      await expect(page.getByRole("heading", { name: "Welcome back" }).isVisible()).resolves.toBe(true);
      await savePicture(page, { path: join(SHOTS, `sign-in-${theme}.png`), fullPage: true });
      await context.close();
    }
  }, 30_000);

  it("sends signed-out visitors from private pages to sign-in", async () => {
    const context = await newContext();
    const page = await context.newPage();
    for (const p of ["/team", "/home", "/account/security", "/team/setup-2fa"]) {
      await page.goto(`${APP}${p}`);
      expect(path(page), p).toBe("/sign-in");
    }
    await context.close();
  }, 30_000);

  it("forces a team member to set up two-factor before the dashboard", async () => {
    staff = await newContext();
    const page = await staff.newPage();
    await signInWithPassword(page, staffEmail);
    await page.waitForURL("**/team/setup-2fa");

    // No way around it: the dashboard sends them straight back.
    await page.goto(`${APP}/team`);
    expect(path(page)).toBe("/team/setup-2fa");

    // Read the key the page shows (as a person would type it into their app).
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    await page.locator('img[alt^="QR code"]').waitFor();
    await savePicture(page, { path: join(SHOTS, "setup-2fa-dark.png"), fullPage: true });
    staffSecret = (await secretBox.getAttribute("data-secret"))!;

    // A wrong code is refused with a friendly message.
    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await page.getByText(/That code didn.t work/).waitFor();
    expect(path(page)).toBe("/team/setup-2fa");

    lastStep = timeStep();
    await page.getByLabel("6-digit code").fill(totp(staffSecret, lastStep));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await saveRecoveryCodes(page);
    await page.waitForURL(`${APP}/team`);
    await expect(page.getByRole("heading", { name: "Team dashboard" }).isVisible()).resolves.toBe(true);

    // Setup is done: its page is no longer offered.
    await page.goto(`${APP}/team/setup-2fa`);
    expect(path(page)).toBe("/team");
  }, 60_000);

  it("asks the team member for a code at the next sign-in", async () => {
    const page = await staff.newPage();
    await page.goto(`${APP}/team`);
    await logOutOfTeam(page);

    await signInWithPassword(page, staffEmail);
    await page.waitForURL("**/team/verify-2fa");
    await page.goto(`${APP}/team`);
    expect(path(page)).toBe("/team/verify-2fa");

    const { code, step } = await freshCode(staffSecret, lastStep);
    lastStep = step;
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(`${APP}/team`);
    await expect(page.getByRole("heading", { name: "Team dashboard" }).isVisible()).resolves.toBe(true);
  }, 90_000);

  it("a passkey signs the team member in, but the code is still required", async () => {
    const page = await staff.newPage();
    await addVirtualPasskeyDevice(page);
    await page.goto(`${APP}/account/security`);
    await page.getByRole("button", { name: "Add a passkey" }).click();
    await page.waitForURL("**/account/security?done=passkey");
    await page.getByText(/Passkey added/).first().waitFor();
    await savePicture(page, { path: join(SHOTS, "account-security-dark.png"), fullPage: true });

    await logOutOfTeam(page);
    await page.getByRole("button", { name: /Use a passkey/ }).click();
    await page.waitForURL("**/team/verify-2fa");

    const { code, step } = await freshCode(staffSecret, lastStep);
    lastStep = step;
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(`${APP}/team`);
  }, 90_000);

  it("sends a client who tries the team pages to their home", async () => {
    const context = await newContext();
    const page = await context.newPage();
    await signInWithPassword(page, clientEmail);
    await page.waitForURL(`${APP}/home`);
    await page.goto(`${APP}/team`);
    expect(path(page)).toBe("/home");
    await page.goto(`${APP}/team/setup-2fa`);
    expect(path(page)).toBe("/home");
    await expect(page.getByRole("heading", { name: `Welcome, ${clientEmail}` }).isVisible()).resolves.toBe(true);
    await savePicture(page, { path: join(SHOTS, "home-dark.png"), fullPage: true });
    await context.close();
  }, 30_000);

  it("signs a client in with an emailed link", async () => {
    const context = await newContext();
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(clientEmail);
    await page.getByRole("button", { name: "Email me a sign-in link instead" }).click();
    await page.getByRole("status").waitFor();

    // Open the link from the email in the same browser (it holds the PKCE key).
    const link = firstLink(await latestEmailHtml(clientEmail));
    expect(link).toContain("/auth/v1/verify");
    await page.goto(link);
    await page.waitForURL(`${APP}/home`);
    // waitFor (not isVisible) so a slow first paint does not fail the test.
    await page.getByRole("heading", { name: `Welcome, ${clientEmail}` }).waitFor();
    await context.close();
  }, 30_000);

  it("a client can turn on two-factor; then each sign-in asks for the code", async () => {
    const context = await newContext();
    const page = await context.newPage();
    await signInWithPassword(page, clientEmail);
    await page.waitForURL(`${APP}/home`);
    await page.goto(`${APP}/account/security`);
    await page.getByRole("link", { name: "Add an authenticator app" }).click();
    await page.getByRole("button", { name: "Continue" }).click(); // the name can stay empty
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    const secret = (await secretBox.getAttribute("data-secret"))!;
    let used = timeStep();
    await page.getByLabel("6-digit code").fill(totp(secret, used));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await saveRecoveryCodes(page);
    await page.waitForURL("**/account/security?done=app");

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/sign-in");
    await signInWithPassword(page, clientEmail);
    await page.waitForURL("**/account/verify-2fa");
    await page.goto(`${APP}/home`);
    expect(path(page)).toBe("/account/verify-2fa");
    const fresh = await freshCode(secret, used);
    used = fresh.step;
    await page.getByLabel("6-digit code").fill(fresh.code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(`${APP}/home`);

    // Clients may turn it off again.
    await page.goto(`${APP}/account/security`);
    await page.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Yes, remove" }).click();
    await page.waitForURL("**/account/security?done=app-removed");
    await context.close();
  }, 90_000);

  it("an unknown email gets the same answer as a known one", async () => {
    const context = await newContext();
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(`nobody-${run}@example.test`);
    await page.getByRole("button", { name: "Email me a sign-in link instead" }).click();
    await expect(page.getByRole("status").textContent()).resolves.toMatch(/If an account exists/);
    await context.close();
  }, 30_000);

  it("an invite link lands on 'set your password', then two-factor setup", async () => {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(inviteEmail);
    if (error) throw error;
    userIds.push(data.user.id);
    await db.query(
      "insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'E2E Manager')",
      [data.user.id, inviteEmail],
    );

    // The invite template links to the site address (SiteURL); point it at the app under test.
    const link = new URL(firstLink(await latestEmailHtml(inviteEmail)));
    expect(link.pathname).toBe("/auth/callback");
    const context = await newContext();
    const page = await context.newPage();
    await page.goto(`${APP}${link.pathname}${link.search}`);
    await page.waitForURL("**/auth/set-password");

    await page.getByLabel("New password").fill("short");
    await page.getByLabel("Type it again").fill("short");
    await page.getByRole("button", { name: "Save password" }).click();
    expect(path(page)).toBe("/auth/set-password"); // the browser refuses a weak password

    await page.getByLabel("New password").fill(PASSWORD);
    await page.getByLabel("Type it again").fill(PASSWORD);
    await page.getByRole("button", { name: "Save password" }).click();
    await page.waitForURL("**/team/setup-2fa");
    await context.close();

    // The same link cannot be used twice.
    const again = await newContext();
    const page2 = await again.newPage();
    await page2.goto(`${APP}${link.pathname}${link.search}`);
    expect(path(page2)).toBe("/sign-in");
    await page2.getByText(/expired or was already used/).waitFor();
    await again.close();
  }, 60_000);

  // Someone who signs in with an emailed link and has no password yet is
  // offered, once, to add one ("Not now" is remembered).
  async function signInByLink(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link instead" }).click();
    await page.getByRole("status").waitFor();
    await page.goto(firstLink(await latestEmailHtml(email)));
  }
  async function newUserWithoutPassword(name: string) {
    const email = `e2e-${name}-${run}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    await acceptTerms(admin, data.user.id);
    userIds.push(data.user.id);
    return email;
  }

  it("after a link sign-in, someone with no password may add one", async () => {
    const email = await newUserWithoutPassword("nopass-add");
    const context = await newContext();
    const page = await context.newPage();
    await signInByLink(page, email);
    await page.waitForURL("**/auth/set-password?from=prompt");
    await page.getByRole("heading", { name: "Add a password?" }).waitFor();
    await savePicture(page, { path: join(SHOTS, "add-password-prompt-dark.png"), fullPage: true });
    await page.getByLabel("New password").fill(PASSWORD);
    await page.getByLabel("Type it again").fill(PASSWORD);
    await page.getByRole("button", { name: "Save password" }).click();
    await page.waitForURL(`${APP}/home`);

    // The password works, and a later link sign-in no longer asks.
    await signOutViaSecurity(page);
    await signInWithPassword(page, email);
    await page.waitForURL(`${APP}/home`);
    await context.close();
  }, 60_000);

  it("'Not now' skips the offer, and it does not come back", async () => {
    const email = await newUserWithoutPassword("nopass-skip");
    const context = await newContext();
    const page = await context.newPage();
    await signInByLink(page, email);
    await page.waitForURL("**/auth/set-password?from=prompt");
    await page.getByRole("button", { name: "Not now" }).click();
    await page.waitForURL(`${APP}/home`);

    // The next emailed-link sign-in goes straight home. (The link is made
    // directly here: Supabase refuses a second sign-in email to the same
    // address within a minute.)
    await signOutViaSecurity(page);
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (error) throw error;
    await page.goto(`${APP}/auth/callback?token_hash=${data.properties.hashed_token}&type=magiclink`);
    await page.waitForURL(`${APP}/home`);
    await context.close();
  }, 60_000);

  // Open sign-up: any visitor creates an account, confirms the email, and
  // lands in their new free lead account.
  // Writes down what the sign-up page does after the button press, so a failure
  // names its cause: clicks, fields the browser refused, form submits, errors
  // on the page, and the server's replies. Only made-up test data is printed,
  // and never what a field holds, only how long it is.
  async function watchSignUp(page: Page) {
    const server: string[] = [];
    page.on("pageerror", (e: Error) => server.push(`page error: ${e.message.slice(0, 200)}`));
    page.on("console", (m: { type(): string; text(): string }) => {
      if (m.type() === "error") server.push(`console: ${m.text().slice(0, 200)}`);
    });
    page.on("request", (r: { method(): string; url(): string }) => {
      if (r.method() === "POST" && r.url().startsWith(APP)) server.push(`POST ${new URL(r.url()).pathname}`);
    });
    page.on("requestfailed", (r: { method(): string; url(): string; failure(): { errorText: string } | null }) => {
      if (r.url().startsWith(APP) && r.method() === "POST") server.push(`POST failed: ${r.failure()?.errorText}`);
    });
    page.on("response", (r: { status(): number; request(): { method(): string }; url(): string }) => {
      if (r.request().method() === "POST" && r.url().startsWith(APP)) server.push(`reply ${r.status()}`);
    });
    await page.addInitScript(() => {
      const log: string[] = ((window as unknown as { signUpLog: string[] }).signUpLog = []);
      const name = (t: EventTarget | null) => {
        const el = t as HTMLElement | null;
        return `${el?.tagName ?? "?"}${el?.getAttribute?.("name") ? `[${el.getAttribute("name")}]` : ""}`;
      };
      for (const type of ["pointerdown", "pointerup", "click", "invalid", "submit", "reset"]) {
        window.addEventListener(type, (e) => {
          const at = "clientX" in e ? ` at ${Math.round((e as MouseEvent).clientX)},${Math.round((e as MouseEvent).clientY)}` : "";
          log.push(`${Math.round(performance.now())}ms ${type} ${name(e.target)}${at}`);
        }, true);
      }
    });
    return async () => {
      const seen = await page.evaluate(() => {
        // The last button that is on screen: the sign-in page can still be in
        // the document, hidden, after the move to sign-up.
        const button = [...document.querySelectorAll("button[type=submit]")]
          .map((el) => el.getBoundingClientRect()).filter((box) => box.width > 0).at(-1);
        return {
          events: (window as unknown as { signUpLog?: string[] }).signUpLog?.slice(-20),
          fields: [...document.querySelectorAll<HTMLInputElement>("form input")].map(
            (i) => `${i.name}:${i.value.length}${i.validity.valid ? "" : " NOT VALID"}`),
          button: button && [button.x, button.y, button.width, button.height].map(Math.round).join(","),
          scrollY: Math.round(window.scrollY),
          alerts: [...document.querySelectorAll('[role="alert"], [role="status"]')].map((el) => el.textContent?.slice(0, 160)),
        };
      }).catch((e: Error) => `page could not be read: ${e.message.slice(0, 200)}`);
      return JSON.stringify({ seen, server: server.slice(-20) });
    };
  }

  // Opens sign-up, fills it in and sends it. True once "check your inbox"
  // shows; false if an error note shows or nothing happens within 25 seconds.
  async function fillAndSendSignUp(page: Page, email: string, method: "password" | "link", screenshot: boolean) {
    await page.goto(`${APP}/sign-in`);
    await page.getByRole("link", { name: "Create an account" }).click();
    await page.waitForURL("**/sign-up");
    await page.getByLabel("Your name").fill("Pat Rivera");
    await page.getByLabel("Company (optional)").fill(`Signup Co ${method}`);
    await page.getByLabel("Email", { exact: true }).fill(email);
    // The "Password / Email link" switch (radio buttons drawn as two tabs).
    if (method === "link") await page.getByText("Email link", { exact: true }).click();
    else await page.getByLabel("Create a password").fill(PASSWORD);
    // The Terms box starts unticked, and the browser refuses the form without it.
    const terms = page.getByRole("checkbox", { name: /I agree to the MioDio Terms of Service/ });
    expect(await terms.isChecked()).toBe(false);
    expect(await terms.evaluate((box: HTMLInputElement) => box.validity.valueMissing)).toBe(true);
    await terms.check();
    if (screenshot) await savePicture(page, { path: join(SHOTS, `sign-up-${method}-dark.png`), fullPage: true });
    // The button stays disabled until the bot check hands over its token;
    // click() waits for that.
    await page.getByRole("button", { name: method === "password" ? "Create account" : "Email me a link to finish" }).click();
    const sent = page.getByText(/Open it to finish creating your account/);
    const errorNote = page.locator('p[role="alert"]'); // ErrorNote in form-bits.tsx
    try {
      await sent.or(errorNote).first().waitFor({ timeout: 25_000 });
    } catch {
      return false; // nothing happened
    }
    return sent.isVisible();
  }

  async function signUp(page: Page, email: string, method: "password" | "link") {
    // The form is filled and sent up to two times, because the bot check talks
    // to Cloudflare over the internet. When nothing happens, the test prints
    // what the page shows, so the cause can be found, and starts again.
    // A taller window, so the whole form fits and the page never scrolls. The
    // recorded failures all had the page scrolled right before the button press,
    // which puts the button where the bot check's frame was a moment earlier. The
    // browser can then hand the press to that frame, and our page never hears it.
    await page.setViewportSize({ width: 1440, height: 1200 });
    const whatHappened = await watchSignUp(page);
    for (let attempt = 1; ; attempt++) {
      if (await fillAndSendSignUp(page, email, method, attempt === 1)) break;
      const button = page.getByRole("button", { name: method === "password" ? "Create account" : "Email me a link to finish" });
      const disabled = await button.isDisabled().catch(() => "missing");
      const shown = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 400);
      console.warn(`sign-up try ${attempt} (${method}) got no answer. Button disabled: ${disabled}. What happened: ${await whatHappened()}`);
      if (attempt === 2) throw new Error(`Sign-up (${method}) got no answer twice. Page: ${shown}`);
    }
    // The account opens only from the link in the email. The branded confirm
    // template links to the site address (SiteURL); point it at the app under test.
    const link = new URL(firstLink(await latestEmailHtml(email)));
    expect(link.pathname).toBe("/auth/callback");
    expect(link.searchParams.get("type")).toBe("email");
    await page.goto(`${APP}${link.pathname}${link.search}`);
    await page.waitForURL(`${APP}/home`);
    const { rows } = await db.query("select id from auth.users where email = $1", [email]);
    userIds.push(rows[0].id);
    // The free lead account, named as typed.
    const org = await db.query(
      `select o.name, o.status, m.role from public.org_members m join public.organizations o on o.id = m.org_id
        where m.user_id = $1`, [rows[0].id]);
    expect(org.rows).toEqual([{ name: `Signup Co ${method}`, status: "lead", role: "owner" }]);
    // The tick is saved with its words, and now belongs to this account.
    const accepted = await db.query(
      "select email, source, checkbox_text, verified_at is not null as verified from private.terms_acceptances where user_id = $1", [rows[0].id]);
    expect(accepted.rows).toEqual([{ email, source: "sign_up", verified: true,
      checkbox_text: "I am at least 18, I am opening this account for business purposes, and I agree to the MioDio Terms of Service. I have read the Privacy Policy." }]);
  }

  it("a visitor creates an account with a password, confirms the email, and can sign in", async () => {
    const email = `e2e-signup-pw-${run}@example.test`;
    const context = await newContext();
    const page = await context.newPage();
    await signUp(page, email, "password");
    await signOutViaSecurity(page);
    await signInWithPassword(page, email);
    await page.waitForURL(`${APP}/home`);
    await context.close();
  }, 120_000); // room for one retry of the sign-up form

  it("a visitor creates an account with emailed links (no password offer afterwards)", async () => {
    const email = `e2e-signup-link-${run}@example.test`;
    const context = await newContext();
    const page = await context.newPage();
    await signUp(page, email, "link");
    await context.close();
  }, 120_000); // room for one retry of the sign-up form

  // Everyone who never ticked the Terms box (older accounts, new Google
  // accounts) is asked right after signing in, before anything else opens.
  it("a client who never accepted the Terms is asked at the next sign-in, once", async () => {
    const email = `e2e-terms-${run}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    userIds.push(data.user.id);
    const context = await newContext();
    const page = await context.newPage();
    await signInWithPassword(page, email);
    await page.waitForURL(`${APP}/account/accept-terms`);
    await savePicture(page, { path: join(SHOTS, "accept-terms-dark.png"), fullPage: true });
    // No way around it: other pages lead back here.
    await page.goto(`${APP}/messages`);
    await page.waitForURL(`${APP}/account/accept-terms`);
    // Without the tick the button does nothing.
    await page.getByRole("button", { name: "Agree and continue" }).click();
    expect((await db.query("select 1 from private.terms_acceptances where user_id = $1", [data.user.id])).rows).toEqual([]);

    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Agree and continue" }).click();
    await page.waitForURL(`${APP}/home`);
    expect((await db.query("select source from private.terms_acceptances where user_id = $1", [data.user.id])).rows).toEqual([{ source: "sign_in" }]);
    await signOutViaSecurity(page);
    await signInWithPassword(page, email);
    await page.waitForURL(`${APP}/home`);
    await context.close();
  }, 60_000);

  // On a slow connection a visitor can type before the page's code is running.
  // The password was then wiped and "Create account" did nothing.
  it("sign-up keeps a password typed before the page has finished loading", async () => {
    const context = await newContext();
    const page = await context.newPage();
    // Hold the page's own code back for a second and a half.
    await page.route("**/_next/static/**/*.js*", async (route: { continue: () => Promise<void> }) => {
      await new Promise((done) => setTimeout(done, 1_500));
      await route.continue();
    });
    await page.goto(`${APP}/sign-up`, { waitUntil: "commit" });
    const password = page.getByLabel("Create a password");
    await password.fill(PASSWORD);
    // The show/hide button works only once the code runs, so keep trying it.
    const show = page.getByRole("button", { name: "Show password" });
    const hide = page.getByRole("button", { name: "Hide password" });
    await expect.poll(async () => {
      if (await show.isVisible()) await show.click();
      return hide.isVisible();
    }, { timeout: 20_000 }).toBe(true);
    expect(await password.inputValue()).toBe(PASSWORD);
    await context.close();
  }, 40_000);

  // Runs last: it changes the client's password, which the tests above use.
  it("a signed-in client can set a new password from Account > Security", async () => {
    const NEW_PASSWORD = "E2e-new-password-456";
    const context = await newContext();
    const page = await context.newPage();
    await signInWithPassword(page, clientEmail);
    await page.waitForURL(`${APP}/home`);

    // The Security page links to "Set your password", marked as opened from there.
    await page.goto(`${APP}/account/security`);
    await page.getByRole("link", { name: "Change password" }).click();
    await page.waitForURL("**/auth/set-password?from=security");
    await page.getByRole("link", { name: "Back to account security" }).waitFor();

    await page.getByLabel("New password").fill(NEW_PASSWORD);
    await page.getByLabel("Type it again").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Save password" }).click();
    await page.waitForURL("**/account/security?done=password");
    await page.getByText("Your password is saved.").first().waitFor();

    // The new password works for the next sign-in.
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/sign-in");
    await page.getByLabel("Email").fill(clientEmail);
    await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
    await context.close();
  }, 60_000);
});
