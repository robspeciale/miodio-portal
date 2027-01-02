// End-to-end proof of the team inbox and the team's vault page, in a real
// browser (Chromium via Playwright), against a full local Supabase and the
// running portal.
//
// What it proves:
//   * a manager sees the client's conversation in /team/messages, unread and
//     "needs reply", with the number on "Messages" in the menu; the
//     dashboard's unread row opens that conversation;
//   * the manager replies: the client sees it from "The team";
//   * the manager adds an internal note: it is stored as a note, and the
//     client never sees it (checked on the client's own page AND in the
//     database, signed in as the client);
//   * the manager starts a new conversation from the client's workspace,
//     and the client sees it in their Messages;
//   * the vault reveal round trip: with a code entered more than 5 minutes
//     ago, Reveal is refused and links to the code page; after a fresh code
//     the person comes straight back, and Reveal shows the secret. Only the
//     successful reveal is in the access log, with the reason.
// It saves screenshots under .shots/ (desktop 1440x900, dark and light).
//
// How "a code entered more than 5 minutes ago" is made without waiting 5
// minutes: Supabase Auth keeps the time of each sign-in step in its own
// table (auth.mfa_amr_claims) and copies it into the "amr" list of every
// new sign-in token. The test moves the manager's authenticator step 10
// minutes back in that table, then refreshes the browser's sign-in token
// (as the portal's server would), so the token carries the old time.
//
// Needs the vault keys (CI makes a test-only pair each run, see
// .github/workflows/ci.yml). Skipped unless E2E_SUPABASE_URL is set. How to
// run: see the top of tests/e2e/auth-flow.test.ts (same setup).
import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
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
// Codes are single-use per 30-second window: wait for a fresh window when needed.
async function freshCode(secret: string, usedStep: number) {
  while (timeStep() <= usedStep) await new Promise((r) => setTimeout(r, 500));
  return { code: totp(secret), step: timeStep() };
}

describe.skipIf(!SUPABASE_URL)("team inbox and team vault, end to end in a browser", () => {
  // Unique names per run, so this file never collides with other test files.
  const run = Date.now();
  const emails = {
    manager: `e2e-inbox-manager-${run}@example.test`,
    owner: `e2e-inbox-owner-${run}@example.test`,
  };
  const clientName = `Seaside Dental ${run}`;
  const SUBJECT = "Starter build";
  const NOTE = `Team only: client sounds worried ${run}`;
  const REPLY = `Next Tuesday works for us ${run}.`;
  const NEW_SUBJECT = `Kickoff call ${run}`;
  const NEW_BODY = "Does Thursday at 10 work for the kickoff?";
  const SECRET = `Inbox-secret-${run}`;
  const REASON = "Connecting the inbox to the reply bot";
  const ids = { manager: "", owner: "", org: "", thread: "", newThread: "", item: "" };
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let manager: BrowserContext; // the manager's browser, kept for the whole file
  let managerSecret = "";
  let lastStep = 0;            // the newest 30-second window whose code was used

  const path = (page: Page) => new URL(page.url()).pathname;
  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `${name}.png`), fullPage: true });
  // What the page shows, for a useful message when a wait fails (CI
  // screenshots cannot be looked at from where these tests are written).
  async function context(page: Page) {
    const main = await page.locator("main").innerText().catch(() => "(no main element)");
    return `url=${page.url()}\n--- main ---\n${String(main).slice(0, 1500)}`;
  }
  async function waitOrExplain(page: Page, what: string, wait: Promise<unknown>) {
    try {
      await wait;
    } catch (error) {
      throw new Error(`Waiting for ${what} failed: ${(error as Error).message}\n${await context(page)}`);
    }
  }
  // Waits until a database query returns a row (a server action finished).
  async function waitForRow(sql: string, params: unknown[]) {
    for (let i = 0; i < 60; i++) {
      const { rows } = await db.query(sql, params);
      if (rows.length) return rows[0];
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`No row for: ${sql}`);
  }

  async function newContext(theme: "dark" | "light" = "dark") {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
    await ctx.addCookies([{ name: "theme", value: theme, url: APP }]);
    return ctx;
  }
  async function signIn(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  // The client's Owner in a fresh browser window.
  async function ownerPage(theme: "dark" | "light" = "dark") {
    const page = await (await newContext(theme)).newPage();
    await signIn(page, emails.owner);
    await page.waitForURL(`${APP}/home`);
    return page;
  }

  // Replaces the sign-in cookies of a browser window with a freshly
  // refreshed session, the way the portal's server refreshes them. The new
  // sign-in token is built by Supabase Auth from its own records, so it
  // carries whatever time auth.mfa_amr_claims holds for the code step.
  async function refreshBrowserSession(ctx: BrowserContext) {
    const jar = new Map<string, string>(
      (await ctx.cookies(APP)).map((c: { name: string; value: string }) => [c.name, c.value]));
    const before = [...jar].filter(([n]) => n.includes("-auth-token")).map(([, v]) => v).join("");
    const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
      },
    });
    const { error } = await sb.auth.refreshSession();
    if (error) throw new Error(`Refreshing the session failed: ${error.message}`);
    // The library writes the cookies just after the refresh event: wait for them.
    for (let i = 0; i < 40; i++) {
      const after = [...jar].filter(([n]) => n.includes("-auth-token")).map(([, v]) => v).join("");
      if (after && after !== before) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await ctx.clearCookies({ name: /-auth-token/ });
    await ctx.addCookies([...jar].filter(([n]) => n.includes("-auth-token"))
      .map(([name, value]) => ({ name, value, url: APP, sameSite: "Lax" })));
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    for (const key of ["manager", "owner"] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email: emails[key], password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      ids[key] = data.user.id;
    }
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'Ivy Inbox')",
      [ids.manager, emails.manager]);
    ids.org = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [clientName]);
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner')", [ids.org, ids.owner]);
    await db.query("insert into public.profiles (user_id, display_name) values ($1, 'Dana Dental')", [ids.owner]);
    await db.query("insert into public.org_assignments (org_id, staff_user_id) values ($1, $2)", [ids.org, ids.manager]);
    // A conversation where the client wrote last.
    ids.thread = await one("insert into public.threads (org_id, subject, created_by) values ($1, $2, $3) returning id",
      [ids.org, SUBJECT, ids.owner]);
    await db.query("insert into public.messages (org_id, thread_id, author_id, kind, body) values ($1, $2, $3, 'client', 'When does it go live?')",
      [ids.org, ids.thread, ids.owner]);

    browser = await chromium.launch();

    // The manager signs in and sets up an authenticator app (team accounts must).
    manager = await newContext();
    const page = await manager.newPage();
    await signIn(page, emails.manager);
    await page.waitForURL("**/team/setup-2fa");
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    managerSecret = (await secretBox.getAttribute("data-secret"))!;
    lastStep = timeStep();
    await page.getByLabel("6-digit code").fill(totp(managerSecret, lastStep));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    // Setting up an app now shows the 10 recovery codes once, before the dashboard.
    await page.waitForURL("**/account/recovery-codes**");
    await page.getByTestId("recovery-codes").waitFor();
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await page.waitForURL(`${APP}/team`);
    await page.close();
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup. The vault access log is "never edited": only the
    // retention switch lets it go, inside this one transaction.
    if (ids.org) {
      await db?.query("begin").catch(() => {});
      await db?.query("set local app.retention_delete = 'on'").catch(() => {});
      await db?.query("delete from public.vault_access_log where org_id = $1", [ids.org]).catch(() => {});
      await db?.query("delete from public.organizations where id = $1", [ids.org]).catch(() => {});
      await db?.query("commit").catch(() => {});
    }
    await db?.query("delete from public.staff_members where user_id = $1", [ids.manager]).catch(() => {});
    for (const id of [ids.manager, ids.owner]) if (id) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("the inbox lists the client's conversation as unread and needing a reply; the dashboard row opens it", async () => {
    const page = await manager.newPage();
    await page.goto(`${APP}/team/messages`);
    const row = page.getByTestId("inbox-row").filter({ hasText: SUBJECT }).filter({ hasText: clientName });
    await waitOrExplain(page, "the inbox row", row.waitFor());
    expect(await row.getAttribute("data-unread")).toBe("true");
    await row.getByText("Needs reply").waitFor();
    await row.getByText("Client: When does it go live?").waitFor();
    // The number on "Messages" in the menu.
    const nav = page.getByRole("navigation", { name: "Team menu" }).getByRole("link", { name: /Messages/ });
    await expect(nav.textContent()).resolves.toMatch(/Messages\s*1/);

    // Filters: this client only, and "needs reply" only, still list it.
    await page.goto(`${APP}/team/messages?org=${ids.org}&needs=1`);
    await row.waitFor();
    await shot(page, "team-inbox-dark");

    // The dashboard's unread row goes to the conversation itself.
    await page.goto(`${APP}/team`);
    await page.locator(`a[href="/team/messages/${ids.thread}"]`).first().click();
    await waitOrExplain(page, "the conversation page", page.waitForURL(`${APP}/team/messages/${ids.thread}`));
    await page.getByRole("heading", { name: SUBJECT }).waitFor();
    // Opening it marks it read.
    await waitForRow("select 1 from public.thread_reads where thread_id = $1 and user_id = $2", [ids.thread, ids.manager]);
    await page.close();
  }, 60_000);

  it("the manager replies as the team; the client sees it from \"The team\"", async () => {
    const page = await manager.newPage();
    await page.goto(`${APP}/team/messages/${ids.thread}`);
    await page.getByLabel("Write a reply to the client").fill(REPLY);
    await page.getByRole("button", { name: "Send reply" }).click();
    await waitOrExplain(page, "the reply on the page", page.getByTestId("team-message").filter({ hasText: REPLY }).waitFor());
    const row = await waitForRow("select author_id, kind, is_internal_note from public.messages where thread_id = $1 and body = $2",
      [ids.thread, REPLY]);
    expect(row).toEqual({ author_id: ids.manager, kind: "staff", is_internal_note: false });
    await page.close();

    const client = await ownerPage();
    await client.goto(`${APP}/messages/${ids.thread}`);
    const message = client.getByTestId("message").filter({ hasText: REPLY });
    await waitOrExplain(client, "the reply on the client's page", message.waitFor());
    await expect(message.textContent()).resolves.toContain("The team");
    expect(await client.content()).not.toContain("Ivy Inbox"); // never a person's name
    await client.context().close();
  }, 60_000);

  it("the manager adds an internal note; the client never sees it, on their page or in the database", async () => {
    const page = await manager.newPage();
    await page.goto(`${APP}/team/messages/${ids.thread}`);
    await page.getByRole("button", { name: "Internal note" }).click();
    await page.getByLabel("Write an internal note").fill(NOTE);
    await page.getByRole("button", { name: "Add note" }).click();
    const note = page.getByTestId("internal-note").filter({ hasText: NOTE });
    await waitOrExplain(page, "the note on the page", note.waitFor());
    await note.getByText("Team only · clients never see this").waitFor();
    const row = await waitForRow("select id, author_id, kind, is_internal_note from public.messages where thread_id = $1 and body = $2",
      [ids.thread, NOTE]);
    expect(row).toMatchObject({ author_id: ids.manager, kind: "staff", is_internal_note: true });
    await shot(page, "team-thread-dark");
    await page.close();

    // The client's own page: the reply is there, the note is not.
    const client = await ownerPage();
    await client.goto(`${APP}/messages/${ids.thread}`);
    await client.getByTestId("message").filter({ hasText: REPLY }).waitFor();
    expect(await client.content()).not.toContain(NOTE);
    await client.goto(`${APP}/messages`);
    await client.getByTestId("thread-row").first().waitFor();
    expect(await client.content()).not.toContain(NOTE);
    await client.context().close();

    // The database, signed in as the client: not in the thread, not even by id.
    const asClient = createClient(SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    const { error } = await asClient.auth.signInWithPassword({ email: emails.owner, password: PASSWORD });
    expect(error).toBeNull();
    const { data: all } = await asClient.from("messages").select("body").eq("thread_id", ids.thread);
    expect((all ?? []).map((m) => m.body)).toContain(REPLY);
    expect((all ?? []).map((m) => m.body)).not.toContain(NOTE);
    const { data: byId } = await asClient.from("messages").select("id").eq("id", row.id);
    expect(byId).toEqual([]);
  }, 90_000);

  it("the manager starts a new conversation from the workspace; the client sees it", async () => {
    const page = await manager.newPage();
    await page.goto(`${APP}/team/clients/${ids.org}`);
    await page.getByRole("link", { name: "Message", exact: true }).click();
    await waitOrExplain(page, "the new conversation form", page.waitForURL(`${APP}/team/messages/new?org=${ids.org}`));
    // The client is already chosen.
    await expect(page.locator('select[name="org"]').inputValue()).resolves.toBe(ids.org);
    await page.getByLabel("Subject").fill(NEW_SUBJECT);
    await page.getByLabel("First message").fill(NEW_BODY);
    await page.getByRole("button", { name: "Start conversation" }).click();
    await waitOrExplain(page, "the new conversation", page.waitForURL(/\/team\/messages\/[0-9a-f-]{36}$/));
    ids.newThread = path(page).split("/").at(-1)!;
    await page.getByRole("heading", { name: NEW_SUBJECT }).waitFor();
    await page.getByTestId("team-message").filter({ hasText: NEW_BODY }).waitFor();
    const thread = await waitForRow("select org_id, created_by, status from public.threads where id = $1", [ids.newThread]);
    expect(thread).toEqual({ org_id: ids.org, created_by: ids.manager, status: "open" });
    await page.close();

    const client = await ownerPage();
    await client.goto(`${APP}/messages`);
    await waitOrExplain(client, "the new conversation in the client's list",
      client.getByTestId("thread-row").filter({ hasText: NEW_SUBJECT }).waitFor());
    await client.context().close();
  }, 60_000);

  it("vault: a reveal with an old code goes to the code page and back, then works", async () => {
    // The client's Owner saves a login (the Files screen, tested in files-vault.test.ts).
    const client = await ownerPage();
    await client.goto(`${APP}/files`);
    await client.getByRole("button", { name: "Add a login" }).first().click();
    const add = client.getByRole("dialog", { name: "Add a login" });
    await add.getByLabel("System name").fill("Office inbox");
    await add.getByLabel("Username or email (optional)").fill("frontdesk@seaside.test");
    await add.getByLabel("Password or key").fill(SECRET);
    await add.getByRole("button", { name: "Save login" }).click();
    ids.item = (await waitForRow("select id from public.vault_items where org_id = $1 and system_name = 'Office inbox'", [ids.org])).id;
    await client.context().close();

    // Make the manager's code "old": move the code step 10 minutes back in
    // Supabase Auth's records, then refresh the browser's sign-in token.
    const moved = await db.query(
      `update auth.mfa_amr_claims set updated_at = now() - interval '10 minutes'
        where authentication_method = 'totp' and session_id in (select id from auth.sessions where user_id = $1)`,
      [ids.manager]);
    expect(moved.rowCount).toBeGreaterThan(0);
    await refreshBrowserSession(manager);

    const vaultPath = `/team/clients/${ids.org}/vault`;
    const page = await manager.newPage();
    // From the workspace's "Vault" link.
    await page.goto(`${APP}/team/clients/${ids.org}`);
    await page.getByRole("link", { name: "Vault", exact: true }).click();
    await waitOrExplain(page, "the vault page", page.waitForURL(`${APP}${vaultPath}`));
    const item = page.getByTestId("team-vault-item").filter({ hasText: "Office inbox" });
    await item.waitFor();
    expect(await page.content()).not.toContain(SECRET);

    // 1. Reveal with the old code: refused, with a link to the code page.
    async function reveal() {
      await item.getByRole("button", { name: "Reveal the saved login for Office inbox" }).click();
      await item.getByLabel(/Why do you need Office inbox\?/).fill(REASON);
      await item.getByRole("button", { name: "Reveal", exact: true }).click();
    }
    await reveal();
    await waitOrExplain(page, "the fresh-code message",
      item.getByText("Enter a code from your authenticator app first.", { exact: false }).waitFor());
    await shot(page, "team-vault-fresh-code-dark");
    const refused = await db.query("select 1 from public.vault_access_log where item_id = $1 and action = 'reveal'", [ids.item]);
    expect(refused.rowCount).toBe(0); // a refused reveal opens nothing and logs no opening

    // 2. The code page, then straight back.
    await item.getByRole("link", { name: "Enter a fresh code" }).click();
    await waitOrExplain(page, "the code page", page.waitForURL(`${APP}/team/verify-2fa?next=${encodeURIComponent(vaultPath)}`));
    const fresh = await freshCode(managerSecret, lastStep);
    lastStep = fresh.step;
    await page.getByLabel("6-digit code").fill(fresh.code);
    await page.getByRole("button", { name: "Continue" }).click();
    await waitOrExplain(page, "the way back to the vault page", page.waitForURL(`${APP}${vaultPath}`));

    // 3. Reveal again: the secret shows, once.
    await item.waitFor();
    await reveal();
    const shown = item.getByTestId("revealed");
    await waitOrExplain(page, "the revealed secret", shown.waitFor());
    await expect(shown.textContent()).resolves.toContain(SECRET);
    await expect(shown.textContent()).resolves.toContain("frontdesk@seaside.test");

    const log = await db.query("select actor_id, actor_is_staff, reason from public.vault_access_log where item_id = $1 and action = 'reveal'",
      [ids.item]);
    expect(log.rows).toEqual([{ actor_id: ids.manager, actor_is_staff: true, reason: REASON }]);

    // The access log on the page shows the opening after a reload.
    await page.reload();
    await page.getByTestId("team-access-log").getByText("Ivy Inbox opened Office inbox").waitFor();
    await page.close();
  }, 150_000);

  it("screenshots: inbox, conversation, new conversation and vault, dark and light", async () => {
    const state = await manager.storageState();
    for (const theme of ["dark", "light"] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme, storageState: state });
      await ctx.addCookies([{ name: "theme", value: theme, url: APP }]);
      const page = await ctx.newPage();
      const pages: [string, string, () => Promise<unknown>][] = [
        ["team-inbox", "/team/messages", () => page.getByTestId("inbox-row").first().waitFor()],
        ["team-thread", `/team/messages/${ids.thread}`, () => page.getByTestId("internal-note").first().waitFor()],
        ["team-new-thread", `/team/messages/new?org=${ids.org}`, () => page.getByRole("button", { name: "Start conversation" }).waitFor()],
        ["team-vault", `/team/clients/${ids.org}/vault`, () => page.getByTestId("team-vault-item").first().waitFor()],
      ];
      for (const [name, url, ready] of pages) {
        await page.goto(`${APP}${url}`);
        await waitOrExplain(page, name, ready());
        await shot(page, `${name}-${theme}`);
      }
      await ctx.close();
    }
  }, 120_000);
});
