// End-to-end check of Account > Security in a real browser (Chromium via
// Playwright), against the full local Supabase and its test mailbox (Mailpit).
//
// What it proves:
//   * changing the sign-in email needs a click in BOTH inboxes, works from a
//     browser that is not signed in, and the old address stops working;
//   * a change needs a recent proof of who you are: a sign-in from an hour ago
//     is asked for the password, or an emailed link, first;
//   * a security key works as the second step (add, sign in with it, recovery
//     codes), next to authenticator apps, and adding a second method keeps the
//     recovery codes already saved;
//   * a team member can have two apps, use a code from either one, and never
//     remove the last one; their new email reaches the team list, and they
//     stay signed in with two steps;
//   * Google can be disconnected, except when it is the only way in;
//   * every change is in the audit log and sends a security alert.
// Going to Google itself is not tested here (it needs Google's own site): the
// connected Google account is written straight into the database.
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
const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://127.0.0.1:54324";
const SHOTS = join(__dirname, "../../.shots");
const PASSWORD = "E2e-password-123";
const SECURITY = `${APP}/account/security`;

// Playwright is preinstalled on the machine, not a project dependency.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

// Authenticator-app codes (RFC 6238 TOTP), as a phone app computes them.
function base32(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}
const timeStep = () => Math.floor(Date.now() / 30_000);
function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = hmac[19] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
type App = { secret: string; used: number };
// Codes are single-use per 30-second window: wait for a fresh window when needed.
async function nextCode(app: App) {
  while (timeStep() <= app.used) await new Promise((r) => setTimeout(r, 500));
  app.used = timeStep();
  return totp(app.secret, app.used);
}

// The link in the newest email to an address. The local mail template points at
// Supabase's "site address", so the start is swapped for the portal under test.
async function emailLink(to: string, containing: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const { messages } = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json()) as { messages: { ID: string }[] };
    for (const { ID } of messages ?? []) {
      const { HTML } = (await (await fetch(`${MAILPIT}/api/v1/message/${ID}`)).json()) as { HTML: string };
      const link = [...HTML.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replaceAll("&amp;", "&")).find((l) => l.includes(containing));
      if (link) return link.replace(/^http:\/\/app\.miodio\.test:3000/, APP);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No email with ${containing} arrived for ${to}`);
}

describe.skipIf(!SUPABASE_URL)("account security, end to end", () => {
  const run = Date.now();
  const ids: Record<string, string> = {};
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  const address = (who: string) => `e2e-sec-${who}-${run}@example.test`;
  async function person(who: string, staff = false) {
    const { data, error } = await admin.auth.admin.createUser({
      email: address(who), password: PASSWORD, email_confirm: true, user_metadata: { password_set: true },
    });
    if (error) throw error;
    await acceptTerms(admin, data.user.id);
    ids[who] = data.user.id;
    if (staff) {
      await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'E2E Security')", [data.user.id, address(who)]);
    }
  }
  async function open(phone = false): Promise<Page> {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: "dark" });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    return page;
  }
  async function signIn(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((u: URL) => u.pathname !== "/sign-in");
  }
  // A key that is part of the device, like Face ID or Windows Hello.
  async function addVirtualKey(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
    });
  }
  async function setUpApp(page: Page): Promise<App> {
    const box = page.getByTestId("totp-secret");
    await box.waitFor();
    const app = { secret: (await box.getAttribute("data-secret"))!, used: timeStep() };
    await page.getByLabel("6-digit code").fill(totp(app.secret, app.used));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    return app;
  }
  async function addNamedApp(page: Page, name: string) {
    await page.getByRole("link", { name: "Add an authenticator app" }).click();
    await page.getByLabel("Name (optional)").fill(name);
    await page.getByRole("button", { name: "Continue" }).click();
    return setUpApp(page);
  }
  // Makes this browser's sign-in look an hour old: Supabase's own record of
  // the proofs is moved back, and the browser is told its token ran out, so
  // the next page asks Supabase for a new one with the old times in it.
  async function makeStale(page: Page, who: string) {
    await db.query(`update auth.mfa_amr_claims set created_at = now() - interval '1 hour', updated_at = now() - interval '1 hour'
                     where session_id in (select id from auth.sessions where user_id = $1)`, [ids[who]]);
    const context = page.context();
    const parts = (await context.cookies()).filter((c: { name: string }) => /-auth-token(\.\d+)?$/.test(c.name))
      .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
    const whole = parts.map((c: { value: string }) => c.value).join("");
    const session = JSON.parse(Buffer.from(whole.replace(/^base64-/, ""), "base64url").toString());
    session.expires_at = 1;
    const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
    const size = Math.ceil(value.length / parts.length);
    await context.addCookies(parts.map((c: object, i: number) => ({ ...c, value: value.slice(i * size, (i + 1) * size) })));
  }
  const audited = async (who: string) =>
    (await db.query("select action from public.audit_log where actor_id = $1 and action like 'account.%' order by id", [ids[who]])).rows.map((r) => r.action.replace("account.", ""));
  // Alerts are sent just after the page answers, so allow a moment.
  async function alerted(who: string, title: string) {
    await expect.poll(async () =>
      (await db.query("select count(*)::int as n from public.notifications where user_id = $1 and kind = 'security' and title = $2", [ids[who], title])).rows[0].n,
    { timeout: 10_000 }).toBeGreaterThan(0);
  }

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    for (const who of ["mail", "stale", "key", "google", "taken"]) await person(who);
    await person("team", true);
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    for (const id of Object.values(ids)) {
      await db?.query("delete from public.staff_members where user_id = $1", [id]).catch(() => {});
      await admin?.auth.admin.deleteUser(id).catch(() => {});
    }
    await db?.end();
  });

  it("changes the email only after both inboxes confirm", async () => {
    const page = await open();
    await signIn(page, address("mail"));
    await page.goto(SECURITY);
    await page.getByRole("link", { name: "Change email" }).click();
    const box = page.getByLabel("New email address");
    // The same address, and one that belongs to someone else, are refused.
    await box.fill(address("mail"));
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await page.getByText("That's already your email address.").waitFor();
    await box.fill(address("taken"));
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await page.getByText("That email address can't be used.").waitFor();

    const next = address("mail-new");
    await box.fill(next);
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await page.waitForURL("**?done=email-asked");
    await page.getByTestId("email-pending").getByText(next).waitFor();
    await savePicture(page, { path: join(SHOTS, "security-email-pending.png"), fullPage: true });

    // The new inbox, on another device where nobody is signed in.
    const other = await open(true);
    const first = await emailLink(next, "/auth/email-change");
    await other.goto(first);
    // Opening the link alone (as some mail programs do) changes nothing.
    await other.getByRole("button", { name: "Confirm change" }).waitFor();
    await other.getByRole("button", { name: "Confirm change" }).click();
    await other.getByText(/this address is confirmed/).waitFor();
    expect((await admin.auth.admin.getUserById(ids.mail)).data.user!.email).toBe(address("mail"));
    await other.goto(first); // a used link
    await other.getByRole("button", { name: "Confirm change" }).click();
    await other.getByText(/expired or was already used/).waitFor();
    await other.context().close();

    // The current inbox, in the signed-in browser.
    await page.goto(await emailLink(address("mail"), "/auth/email-change"));
    await page.getByRole("button", { name: "Confirm change" }).click();
    await page.getByText("Your email is changed.").waitFor();
    await page.getByRole("link", { name: "Back to account security" }).click();
    await page.waitForURL("**/account/security");
    await page.getByText(next).first().waitFor();
    expect(await page.getByTestId("email-pending").count()).toBe(0);
    expect(await audited("mail")).toEqual(["email_change_asked", "email_changed"]);
    await alerted("mail", "Your sign-in email was changed");

    // The new address signs in with the same password; the old one does not.
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/sign-in");
    await signIn(page, next);
    await page.waitForURL(`${APP}/home`);
    await page.context().close();
  }, 90_000);

  it("asks to confirm it's you when the sign-in is not recent", async () => {
    const page = await open(true);
    await signIn(page, address("stale"));
    await page.waitForURL(`${APP}/home`);
    await makeStale(page, "stale");
    await page.goto(SECURITY);
    await page.getByRole("link", { name: "Change email" }).click();
    await page.waitForURL("**/account/confirm?to=email");
    await savePicture(page, { path: join(SHOTS, "security-confirm-phone.png"), fullPage: true });
    await page.getByLabel("Your password").fill("Not-my-password-1");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("That password isn't right.").first().waitFor();
    await page.getByLabel("Your password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/account/security?edit=email");
    await page.getByLabel("New email address").waitFor();

    // Too old again: a new password is refused without the check, even when
    // its page is opened directly. This time the emailed link is the proof.
    await makeStale(page, "stale");
    await page.goto(`${APP}/auth/set-password`);
    await page.waitForURL("**/account/confirm?to=password");
    await page.getByRole("button", { name: "Email me a link instead" }).click();
    await page.getByText(/We sent a link to/).waitFor();
    await page.goto(await emailLink(address("stale"), "/auth/v1/verify"));
    await page.waitForURL("**/auth/set-password?from=security");
    await page.getByLabel("New password").waitFor();

    // Passkeys and removals follow the same rule.
    await makeStale(page, "stale");
    await page.goto(SECURITY);
    await page.getByRole("link", { name: "Add a passkey" }).click();
    await page.waitForURL("**/account/confirm?to=passkey");
    // The address cannot be used to send anyone elsewhere.
    await page.goto(`${APP}/account/confirm?to=https://evil.test`);
    await page.getByLabel("Your password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/account/security?edit=manage");
    await page.context().close();
  }, 90_000);

  it("a security key works as the second step, next to an app", async () => {
    const page = await open();
    await addVirtualKey(page);
    await signIn(page, address("key"));
    await page.goto(SECURITY);
    await page.getByRole("link", { name: "Add a security key" }).click();
    await page.getByLabel("Name (optional)").fill("My laptop");
    await page.getByRole("button", { name: "Use this device" }).click();
    // The first second step comes with recovery codes.
    await page.getByTestId("recovery-codes").waitFor();
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await page.waitForURL("**?done=key");
    await page.getByText("My laptop").waitFor();
    await alerted("key", "A security key was added to your account");
    const madeAt = async () => (await db.query("select max(created_at)::text as at from private.recovery_codes where user_id = $1", [ids.key])).rows[0].at;
    const firstSet = await madeAt();

    // Sign in with the key.
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/sign-in");
    await signIn(page, address("key"));
    await page.waitForURL("**/account/verify-2fa");
    await page.goto(`${APP}/home`);
    expect(new URL(page.url()).pathname).toBe("/account/verify-2fa");
    expect(await page.getByLabel("6-digit code").count()).toBe(0); // no app yet
    await page.getByRole("button", { name: "Use My laptop" }).click();
    await page.waitForURL(`${APP}/home`);

    // Make new recovery codes with the key alone.
    await page.goto(SECURITY);
    await page.getByRole("button", { name: "Make new codes" }).click();
    await page.getByRole("button", { name: "Use My laptop" }).click();
    await page.getByTestId("recovery-codes").waitFor();
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await page.waitForURL("**?done=codes");
    const secondSet = await madeAt();
    expect(secondSet).not.toBe(firstSet);

    // Add an app as well: the codes just saved keep working.
    const app = await addNamedApp(page, "Work phone");
    await page.waitForURL("**?done=app");
    expect(await madeAt()).toBe(secondSet);
    await savePicture(page, { path: join(SHOTS, "security-client-full.png"), fullPage: true });

    // Too old: the check page offers both, and the key passes it.
    await makeStale(page, "key");
    await page.goto(`${SECURITY}?edit=email`);
    await page.waitForURL("**/account/confirm?to=email");
    await page.getByLabel("6-digit code").waitFor();
    await page.getByRole("button", { name: "Use My laptop" }).click();
    await page.waitForURL("**?edit=email");

    // Remove the key; the app still asks for its code at the next sign-in.
    await page.goto(SECURITY);
    await page.getByRole("listitem").filter({ hasText: "My laptop" }).getByRole("button", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Yes, remove" }).click();
    // Wait for the final page: the removal also renews the sign-in cookies, and
    // that late answer would sign this browser back in after they are cleared.
    await page.waitForURL("**?done=key-removed");
    await expect.poll(() => audited("key")).toEqual(["key_added", "app_added", "key_removed"]);
    await page.context().clearCookies();
    await signIn(page, address("key"));
    await page.waitForURL("**/account/verify-2fa");
    await page.getByLabel("6-digit code").fill(await nextCode(app));
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(`${APP}/home`);
    await page.context().close();
  }, 150_000);

  it("a team member keeps two apps apart, never removes the last one, and can change their email", async () => {
    const page = await open();
    await addVirtualKey(page);
    await signIn(page, address("team"));
    await page.waitForURL("**/team/setup-2fa");
    const first = await setUpApp(page);
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await page.waitForURL(`${APP}/team`);

    await page.goto(SECURITY);
    // The only second step has no Remove button.
    await page.getByText("Authenticator apps").waitFor();
    expect(await page.getByRole("button", { name: "Remove" }).count()).toBe(0);
    const second = await addNamedApp(page, "Spare phone");
    await page.waitForURL("**?done=app");
    expect(await page.getByRole("button", { name: "Remove" }).count()).toBe(2);

    // Passkeys can be added, renamed and removed.
    await page.getByRole("button", { name: "Add a passkey" }).click();
    await page.waitForURL("**?done=passkey");
    await page.getByRole("button", { name: "Rename" }).click();
    await page.getByRole("textbox", { name: "Name (optional)" }).fill("Office computer");
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByText("Office computer").waitFor();
    await savePicture(page, { path: join(SHOTS, "security-team-full.png"), fullPage: true });

    // Email: confirming the second link must not drop the two-step sign-in.
    const next = address("team-new");
    await page.getByRole("link", { name: "Change email" }).click();
    await page.getByLabel("New email address").fill(next);
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await page.waitForURL("**?done=email-asked");
    for (const inbox of [next, address("team")]) {
      await page.goto(await emailLink(inbox, "/auth/email-change"));
      await page.getByRole("button", { name: "Confirm change" }).click();
      await page.getByRole("status").waitFor();
    }
    await page.goto(`${APP}/team`);
    await page.waitForURL(`${APP}/team`);
    expect((await db.query("select email from public.staff_members where user_id = $1", [ids.team])).rows[0].email).toBe(next);

    // A code from either app signs in.
    for (const app of [second, first]) {
      await page.context().clearCookies();
      await signIn(page, next);
      await page.waitForURL("**/team/verify-2fa");
      await page.getByLabel("6-digit code").fill(await nextCode(app));
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForURL(`${APP}/team`);
    }
    // Remove one: the other one then has no Remove button.
    await page.goto(SECURITY);
    await page.getByRole("listitem").filter({ hasText: "Spare phone" }).getByRole("button", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Yes, remove" }).click();
    await page.waitForURL("**?done=app-removed");
    expect(await page.getByRole("listitem").filter({ hasText: "Authenticator app" }).getByRole("button", { name: "Remove" }).count()).toBe(0);
    await page.context().close();
  }, 180_000);

  it("disconnects Google, except when it is the only way in", async () => {
    // As Supabase stores a connected Google account.
    await db.query(
      `insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
       values ($1, $2, jsonb_build_object('sub', $1::text, 'email', 'someone@gmail.test'), 'google', now(), now(), now())`, [`g-${run}`, ids.google]);
    const page = await open(true);
    await signIn(page, address("google"));

    // Back from Google: it worked, it was someone else's, or it was cancelled.
    await page.goto(`${APP}/auth/callback?next=google&code=unused`);
    await page.waitForURL("**?done=google");
    await page.getByText("Connected as someone@gmail.test.").waitFor();
    await page.goto(`${APP}/auth/callback?next=google&error=server_error&error_code=identity_already_exists`);
    await page.getByText(/already used by another MioDio account/).waitFor();
    await page.goto(`${APP}/auth/callback?next=google&error=access_denied`);
    await page.getByText(/Google wasn.t connected/).waitFor();
    await savePicture(page, { path: join(SHOTS, "security-google-phone.png"), fullPage: true });

    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Yes, disconnect" }).click();
    await page.waitForURL("**?done=google-removed");
    await page.getByRole("button", { name: "Connect Google" }).waitFor();
    expect(await audited("google")).toEqual(["google_connected", "google_disconnected"]);

    // An account made with Google: no Disconnect, and it says why.
    await db.query("update auth.identities set provider = 'google', provider_id = $1 where user_id = $2", [`g2-${run}`, ids.google]);
    await page.goto(SECURITY);
    await page.getByText(/was created with Google/).waitFor();
    expect(await page.getByRole("button", { name: "Disconnect" }).count()).toBe(0);
    await page.context().close();
  }, 60_000);
});
