// End-to-end check of accepting an invitation, in a real browser, against
// the full local Supabase and its test mailbox (Mailpit).
//
// What it proves:
//   * a NEW person: Supabase's invite email carries our invitation link;
//     clicking it signs them in, adds them to the company with the invited
//     role, and asks them to set a password;
//   * a person who ALREADY has an account: signed in, they open the
//     invitation link, press Accept and land on their home, now a member;
//   * when Supabase's one-hour sign-in link no longer works, the person is
//     sent to the invitation page, which offers a fresh link.
// The invitation rows are created the way public.create_invitation would
// (the token's SHA-256 only), straight in the database, because there is no
// "invite a teammate" screen yet.
//
// Skipped unless E2E_SUPABASE_URL is set. How to run: see the top of
// tests/e2e/auth-flow.test.ts (CI job "e2e" runs it).
import { createHash, randomBytes } from "node:crypto";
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

/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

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
const newToken = () => randomBytes(32).toString("base64url");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe.skipIf(!SUPABASE_URL)("accepting invitations, end to end in a browser", () => {
  const run = Date.now();
  const ownerEmail = `e2e-inv-owner-${run}@example.test`;
  const newEmail = `e2e-inv-new-${run}@example.test`;
  const existingEmail = `e2e-inv-existing-${run}@example.test`;
  const userIds: string[] = [];
  let orgId = "";
  let ownerId = "";
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  const newPage = async (): Promise<Page> =>
    (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" })).newPage();
  const path = (page: Page) => new URL(page.url()).pathname;

  // An open invitation into the test company, as create_invitation makes it.
  async function seedInvitation(email: string, role: "owner" | "member") {
    const token = newToken();
    await db.query(
      `insert into public.invitations (org_id, email, client_role, token_hash, invited_by) values ($1, $2, $3, $4, $5)`,
      [orgId, email, role, sha(token), ownerId]);
    return token;
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    for (const email of [ownerEmail, existingEmail]) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      userIds.push(data.user.id);
    }
    ownerId = userIds[0];
    orgId = (await db.query("insert into public.organizations (name, status) values ('E2E Invite Co', 'client') returning id")).rows[0].id;
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner')", [orgId, ownerId]);
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Deleting the company removes its members and invitations.
    if (orgId) await db?.query("delete from public.organizations where id = $1", [orgId]).catch(() => {});
    for (const id of userIds) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("a new person: the invite email signs them in, adds them as invited, then asks for a password", async () => {
    const token = await seedInvitation(newEmail, "owner");
    // Exactly what src/lib/invitations/send.ts does for a new address.
    const { data, error } = await admin.auth.admin.inviteUserByEmail(newEmail, { redirectTo: `${APP}/invite/${token}` });
    if (error) throw error;
    userIds.push(data.user.id);

    const link = new URL(firstLink(await latestEmailHtml(newEmail)));
    expect(link.pathname).toBe("/auth/callback");
    expect(link.searchParams.get("redirect_to")).toBe(`${APP}/invite/${token}`);

    const page = await newPage();
    await page.goto(`${APP}${link.pathname}${link.search}`);
    await page.waitForURL("**/auth/set-password");
    const member = (await db.query("select role, status from public.org_members where org_id = $1 and user_id = $2", [orgId, data.user.id])).rows;
    expect(member).toEqual([{ role: "owner", status: "active" }]);
    const inv = (await db.query("select accepted_by from public.invitations where token_hash = $1", [sha(token)])).rows[0];
    expect(inv.accepted_by).toBe(data.user.id);

    // The invitation link now says it was used.
    await page.goto(`${APP}/invite/${token}`);
    await page.getByRole("heading", { name: "This invitation was already used" }).waitFor();
    await page.context().close();
  }, 60_000);

  it("an existing account: sign in, open the link, accept, and land home as a member", async () => {
    const token = await seedInvitation(existingEmail, "member");
    const page = await newPage();
    // Signed out: the page names the company and asks them to sign in first.
    await page.goto(`${APP}/invite/${token}`);
    await page.getByRole("heading", { name: "Join E2E Invite Co" }).waitFor();
    await savePicture(page, { path: join(SHOTS, "invite-signed-out-dark.png"), fullPage: true });

    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(existingEmail);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);

    await page.goto(`${APP}/invite/${token}`);
    await page.getByRole("button", { name: "Accept and continue" }).click();
    await page.waitForURL(`${APP}/home`);
    const member = (await db.query("select role from public.org_members where org_id = $1 and user_id = $2", [orgId, userIds[1]])).rows;
    expect(member).toEqual([{ role: "member" }]);
    await page.context().close();
  }, 60_000);

  it("someone signed in with another address cannot accept", async () => {
    const token = await seedInvitation(`e2e-inv-other-${run}@example.test`, "member");
    const page = await newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(existingEmail);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
    await page.goto(`${APP}/invite/${token}`);
    await page.getByText(/signed in with a different email address/).waitFor();
    expect(await page.getByRole("button", { name: "Accept and continue" }).count()).toBe(0);
    await page.context().close();
  }, 60_000);

  it("a sign-in link that no longer works leads to the invitation page, which offers a fresh one", async () => {
    const token = await seedInvitation(`e2e-inv-late-${run}@example.test`, "member");
    const page = await newPage();
    await page.goto(`${APP}/auth/callback?token_hash=${"0".repeat(56)}&type=invite&redirect_to=${encodeURIComponent(`${APP}/invite/${token}`)}`);
    await page.waitForURL(`**/invite/${token}?link=expired`);
    expect(path(page)).toBe(`/invite/${token}`);
    await page.getByRole("button", { name: "Send me a fresh link" }).waitFor();
    await savePicture(page, { path: join(SHOTS, "invite-fresh-link-dark.png"), fullPage: true });
    await page.context().close();
  }, 60_000);
});
