// End-to-end check of the proposal link page (/o/<link code>), against the
// real running portal and a full local Supabase, in a real browser.
//
// What it proves:
//   * an unknown link says "not available";
//   * a sent proposal's link asks for the emailed code and shows the
//     signer's email partly hidden;
//   * "Email me a code" reaches the server (CI has no email key, so it
//     answers that the email could not be sent) and records the code;
//   * with an open session cookie the page shows the proposal itself.
// The code checks themselves (tries, expiry, limits) are proven in
// tests/db/proposal-access.test.ts.
// Skipped unless E2E_SUPABASE_URL is set (see auth-flow.test.ts).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

// Playwright is preinstalled on the machine, not a project dependency, so its
// types are not available to the type checker here: use a loose stand-in.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const code = randomBytes(32).toString("base64url"); // the proposal's link code
const token = randomBytes(32).toString("base64url"); // a session token for the last test

describe.skipIf(!SUPABASE_URL)("proposal link page, end to end", () => {
  let db: Client;
  let browser: Browser;
  const quoteId = randomUUID();

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    browser = await chromium.launch();
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    // A client company with one sent proposal and its link. The quote rules
    // are skipped for the insert (inside one transaction) so the test does
    // not have to walk it through draft, approve and issue.
    const org = (await db.query("insert into public.organizations (name, status) values ($1, 'client') returning id",
      [`E2E Proposal ${Date.now()}`])).rows[0].id as string;
    await db.query("begin");
    await db.query("alter table public.quotes disable trigger quote_guard");
    await db.query(
      `insert into public.quotes (id, org_id, status, title, scope, signer_name, signer_email, client_legal_name, valid_until, sent_at)
       values ($1, $2, 'sent', 'Website rebuild', 'A new five-page site.', 'Ann Owner', 'ann@example.com', 'Ann Co LLC',
               current_date + 10, now())`, [quoteId, org]);
    await db.query("alter table public.quotes enable trigger quote_guard");
    await db.query("commit");
    await db.query(
      `insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
       values ($1, $2, $3, '{}'::jsonb, $4)`, [quoteId, org, sha(code), "6".repeat(64)]);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await db?.end();
  });

  it("an unknown link is not available", async () => {
    const page = await browser.newPage();
    await page.goto(`${APP}/o/${randomBytes(32).toString("base64url")}`);
    await expect.poll(() => page.locator("main").textContent()).toContain("This link is not available");
    await page.close();
  });

  it("a sent proposal asks for the code, and the button reaches the server", async () => {
    const page = await browser.newPage();
    await page.goto(`${APP}/o/${code}`);
    const main = page.locator("main");
    await expect.poll(() => main.textContent()).toContain("a**@example.com");
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect.poll(() => main.textContent()).toContain("couldn't send the email");
    const events = (await db.query("select event from public.proposal_events where quote_id = $1 order by id", [quoteId])).rows;
    expect(events.map((e) => e.event)).toEqual(["opened", "code_sent"]);
    await page.close();
  });

  it("an open session shows the proposal", async () => {
    await db.query("insert into public.proposal_sessions (token_hash, quote_id, expires_at) values ($1, $2, now() + interval '1 hour')",
      [sha(token), quoteId]);
    const context = await browser.newContext();
    await context.addCookies([{ name: "miodio_proposal", value: token, domain: new URL(APP).hostname, path: `/o/${code}` }]);
    const page = await context.newPage();
    await page.goto(`${APP}/o/${code}`);
    const main = page.locator("main");
    await expect.poll(() => main.textContent()).toContain("Website rebuild");
    expect(await main.textContent()).toContain("Prepared for Ann Co LLC");
    expect(await main.textContent()).toContain("A new five-page site.");
    await context.close();
  });
});
