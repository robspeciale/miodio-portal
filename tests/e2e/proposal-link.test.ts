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

// Step 3: the "Before you sign" disclosure, then the NDA and Terms boxes and
// the signature on the same page. Uses its own proposal so the tests above
// stay independent. No countersignature is adopted here, so MioDio's box
// shows the red SAMPLE mark (allowed for a proposal issued before adoption
// only in tests; the database rules are proven in tests/db/proposal-sign).
describe.skipIf(!SUPABASE_URL)("proposal signing, end to end", () => {
  let db: Client;
  let browser: Browser;
  const quoteId = randomUUID();
  const signCode = randomBytes(32).toString("base64url");
  const signToken = randomBytes(32).toString("base64url");

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    browser = await chromium.launch();
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    // A sent proposal that has every field the NDA needs, its link, and an
    // open session (as if the emailed code was already entered).
    const org = (await db.query("insert into public.organizations (name, status) values ($1, 'client') returning id",
      [`E2E Sign ${Date.now()}`])).rows[0].id as string;
    await db.query("begin");
    await db.query("alter table public.quotes disable trigger quote_guard");
    await db.query(
      `insert into public.quotes (id, org_id, status, title, scope, signer_name, signer_email, signer_title,
         client_legal_name, client_entity, client_address, purpose, valid_until, sent_at)
       values ($1, $2, 'sent', 'Booking assistant', 'An AI booking assistant.', 'Bea Owner', 'bea@example.com',
               'Owner', 'Bea Co LLC', 'a Florida limited liability company', '1 Main St, Tampa, FL 33602',
               'building an AI booking assistant', current_date + 10, now())`, [quoteId, org]);
    // One line with its price: a proposal without prices can't be signed.
    await db.query("alter table public.quote_items disable trigger user");
    await db.query(`insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, unit_price_cents, position)
      select $1, $2, id, 'AI booking assistant', 1, 100000, 1 from public.offers where key = 'fiber_simple'`, [org, quoteId]);
    await db.query("alter table public.quote_items enable trigger user");
    await db.query("update public.quotes set total_cents = 100000, deposit_percent = 50 where id = $1", [quoteId]);
    await db.query("alter table public.quotes enable trigger quote_guard");
    await db.query("commit");
    await db.query(
      `insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
       values ($1, $2, $3, '{}'::jsonb, $4)`, [quoteId, org, sha(signCode), "7".repeat(64)]);
    await db.query("insert into public.proposal_sessions (token_hash, quote_id, expires_at) values ($1, $2, now() + interval '1 hour')",
      [sha(signToken), quoteId]);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await db?.end();
  });

  it("agree to the disclosure, read the NDA, check every box and sign", async () => {
    const context = await browser.newContext();
    await context.addCookies([{ name: "miodio_proposal", value: signToken, domain: new URL(APP).hostname, path: `/o/${signCode}` }]);
    const page = await context.newPage();
    await page.goto(`${APP}/o/${signCode}`);

    // 1. The "Before you sign" box: its checkbox unlocks only at the end.
    const dialog = page.getByRole("dialog");
    await expect.poll(() => dialog.textContent()).toContain("Before you sign");
    await dialog.locator("div[tabindex='0']").evaluate((el: HTMLElement) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll"));
    });
    await dialog.getByRole("checkbox").check();
    await dialog.getByRole("button", { name: "Agree and continue" }).click();
    await expect.poll(() => page.getByRole("dialog").count()).toBe(0);

    // 2. The NDA box: scroll it to the end, then the boxes can be checked.
    const main = page.locator("main");
    expect(await main.textContent()).toContain("Bea Co LLC");
    expect(await main.textContent()).toContain("SAMPLE");
    await page.getByTestId("nda-box").evaluate((el: HTMLElement) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll"));
    });
    for (const box of await page.getByTestId("confirmations").getByRole("checkbox").all()) await box.check();

    // 3. The typed signature (name already filled in) and Sign.
    await page.getByTestId("sign-button").click();
    await expect.poll(() => main.textContent(), { timeout: 20_000 }).toContain("Signed. Thank you!");

    // The database has the accepted quote, the signed contract and the trail.
    const quote = (await db.query("select status from public.quotes where id = $1", [quoteId])).rows[0];
    expect(quote.status).toBe("accepted");
    const sig = (await db.query(
      `select s.method, s.typed_style, s.checks->>'nda' as nda from public.signatures s
         join public.contracts c on c.id = s.contract_id where c.quote_id = $1`, [quoteId])).rows;
    expect(sig).toEqual([{ method: "typed", typed_style: "classic", nda: "true" }]);
    const events = (await db.query("select event from public.proposal_events where quote_id = $1 order by id", [quoteId])).rows;
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["consented", "nda_read", "signed"]));

    // Step 5: the pay card. CI has no Stripe keys, so it shows the deposit
    // is due but online payment is not open yet.
    await page.reload();
    await expect.poll(() => page.getByTestId("pay-section").count(), { timeout: 15_000 }).toBe(1);
    if (!process.env.E2E_STRIPE) expect(await page.getByTestId("pay-not-set-up").textContent()).toContain("Online payment opens here soon");

    // Step 4: a few seconds later the sealed PDF exists, with its seal facts.
    const sealedRow = async () => (await db.query(
      `select f.sha256, s.cert_sha256 from public.contracts c
         join public.files f on f.id = c.signed_pdf_file_id
         join public.contract_seals s on s.contract_id = c.id
        where c.quote_id = $1`, [quoteId])).rows[0] as { sha256: string; cert_sha256: string } | undefined;
    await expect.poll(sealedRow, { timeout: 45_000, interval: 1_000 }).toBeTruthy();
    const sealed = (await sealedRow())!;

    // The page's download link gives the same bytes.
    const download = await page.request.get(`${APP}/o/${signCode}/pdf`);
    expect(download.ok()).toBe(true);
    const pdf = await download.body();
    expect(createHash("sha256").update(pdf).digest("hex")).toBe(sealed.sha256);
    expect(pdf.toString("latin1")).toContain("/ByteRange");

    // The Verify page says it is genuine; one changed byte says it is not.
    await page.goto(`${APP}/verify`);
    await page.getByTestId("verify-file").setInputFiles({ name: "signed.pdf", mimeType: "application/pdf", buffer: pdf });
    await expect.poll(() => page.locator("main").textContent(), { timeout: 15_000 }).toContain("Genuine");
    const changed = Buffer.from(pdf);
    changed[100] = changed[100]! ^ 1;
    await page.getByTestId("verify-file").setInputFiles({ name: "changed.pdf", mimeType: "application/pdf", buffer: changed });
    await expect.poll(() => page.locator("main").textContent(), { timeout: 15_000 }).toContain("No match");
    await context.close();
  }, 120_000);
});
