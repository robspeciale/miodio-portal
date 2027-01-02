// End-to-end check of an online order, in a real browser, against the running
// portal and a full local Supabase:
//   * on a phone, the customer sees what is and isn't included right above
//     every box, and can't sign until every box is ticked;
//   * the words and the time of each box are saved with the signature;
//   * after the payment, the team signs it for MioDio on the Orders page.
// The rules themselves are proven in tests/db/orders.test.ts.
// Skipped unless E2E_SUPABASE_URL is set (see auth-flow.test.ts).
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BINDING_NOTE, BUILD_REFUND_SUMMARY, NOT_INCLUDED_LIST, orderBoxes, SIGNING_NOTICE } from "@/lib/legal/words";
import { savePicture } from "./picture";

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = join(__dirname, "../../.shots");
const PASSWORD = "E2e-password-123";
// Playwright is preinstalled, not a project dependency: a loose stand-in.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;

const BOXES = orderBoxes(true);
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

// Authenticator-app codes, as in tests/e2e/auth-flow.test.ts.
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

describe.skipIf(!SUPABASE_URL)("an online order, end to end", () => {
  const run = Date.now(), email = `e2e-order-admin-${run}@example.test`;
  const quoteId = randomUUID();
  const code = randomBytes(32).toString("base64url"), token = randomBytes(32).toString("base64url");
  let db: Client, browser: Browser, org = "", counter = "";

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch();
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    const admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'admin', $2, 'Alex Admin')", [data.user.id, email]);

    // A placed order: its agreement, its link, and an open session.
    org = (await db.query("insert into public.organizations (name, status) values ($1, 'client') returning id", [`E2E Order ${run}`])).rows[0].id;
    await db.query("begin");
    await db.query("alter table public.quotes disable trigger user");
    await db.query(
      `insert into public.quotes (id, org_id, status, source, title, purpose, scope, deliverables, not_included, timeline, confirmations, sign_note,
         total_cents, deposit_percent, signer_name, signer_email, signer_title, client_legal_name, client_entity, client_address, valid_until, sent_at)
       values ($1, $2, 'sent', 'buy_online', 'AI Fiber, Standard', 'Build what was ordered.', 'One AI Fiber', $3, $4, 'Building takes time.', $5, $6,
         200000, 50, 'Ana Diaz', 'ana@example.com', 'Owner', 'Diaz Plumbing LLC', 'a Florida limited liability company', '1 Main St, Tampa, FL 33602', current_date + 10, now())`,
      [quoteId, org, "AI Fiber, Standard (quantity: 1):\nAnswers web forms\nTesting before hand-off\nA walkthrough", NOT_INCLUDED_LIST.join("\n"),
        JSON.stringify(BOXES), BINDING_NOTE]);
    await db.query("alter table public.quote_items disable trigger user");
    await db.query(`insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, unit_price_cents, position)
      select $1, $2, id, 'AI Fiber, Standard', 1, 200000, 1 from public.offers where key = 'fiber_standard'`, [org, quoteId]);
    await db.query("alter table public.quote_items enable trigger user");
    await db.query("alter table public.quotes enable trigger user");
    await db.query("commit");
    await db.query(
      `insert into public.orders (org_id, channel, kind, lines, total_cents, buyer_name, buyer_email, quote_id) values ($1, 'website', 'placed',
         '[{"offer": "fiber_standard", "name": "AI Fiber, Standard", "quantity": 1, "unit_cents": 200000}]', 200000, 'Ana Diaz', 'ana@example.com', $2)`, [org, quoteId]);
    await db.query("insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key) values ($1, $2, $3, '{}'::jsonb, $4)",
      [quoteId, org, sha(code), "8".repeat(64)]);
    await db.query("insert into public.proposal_sessions (token_hash, quote_id, expires_at, consented_at, consent_version) values ($1, $2, now() + interval '1 hour', now(), 'erd-2026-12-11')",
      [sha(token), quoteId]);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await db?.end();
  });

  it("the customer ticks every box, then signs, on a phone", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addCookies([{ name: "miodio_proposal", value: token, domain: new URL(APP).hostname, path: `/o/${code}` }]);
    const page = await context.newPage();
    await page.goto(`${APP}/o/${code}`);
    const boxes = page.getByTestId("confirmations");
    await boxes.waitFor();
    const text: string = await page.locator("main").innerText();
    const at = ["\nIncluded", "\nNot included", "\nPrice", BUILD_REFUND_SUMMARY, SIGNING_NOTICE, BOXES[0]].map((w) => text.indexOf(w));
    expect(at.every((n, i) => n > (at[i - 1] ?? 0)), String(at)).toBe(true);
    expect(text).toContain(BINDING_NOTE);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await savePicture(page, { path: join(SHOTS, "order-sign-phone.png"), fullPage: true });

    await page.getByTestId("nda-box").evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
    for (const doc of ["proposal", "nda"]) {
      const pdf = await context.request.get(`${APP}/o/${code}/documents/${doc}`);
      expect([pdf.status(), pdf.headers()["content-type"]], doc).toEqual([200, "application/pdf"]);
    }
    expect((await page.request.fetch(`${APP}/o/${randomBytes(32).toString("base64url")}/documents/proposal`)).status()).toBe(404);
    const ticks = boxes.getByRole("checkbox");
    expect(await ticks.count()).toBe(BOXES.length);
    for (let i = 0; i < BOXES.length - 1; i++) {
      expect(await ticks.nth(i).isChecked()).toBe(false); // every box starts empty
      await ticks.nth(i).check();
    }
    expect(await page.getByTestId("sign-button").isDisabled()).toBe(true);
    await ticks.nth(BOXES.length - 1).check();
    await page.getByTestId("sign-button").click();
    await expect.poll(() => page.getByTestId("signed-note").textContent(), { timeout: 20_000 }).toContain("MioDio signs once your first payment clears");
    await savePicture(page, { path: join(SHOTS, "order-signed-phone.png"), fullPage: true });
    await context.close();

    const { checks } = (await db.query("select s.checks from public.signatures s join public.contracts c on c.id = s.contract_id where c.quote_id = $1", [quoteId])).rows[0];
    expect(checks.confirmations.map((c: { text: string }) => c.text)).toEqual(BOXES);
    expect(checks.confirmations.every((c: { at: string }) => Math.abs(Date.now() - Date.parse(c.at)) < 120_000)).toBe(true);
  }, 60_000);

  it("the team signs it for MioDio once it is paid", async () => {
    await db.query(`insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, paid_at)
      values ($1, $2, 'deposit', 'ach', 100000, 100000, 'paid', now())`, [quoteId, org]);
    counter = (await db.query(`insert into public.countersignatures (image_png, sha256, adoption_text)
      values ('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', $1, 'I adopt this image as my signature for testing.') returning id`, [randomBytes(32).toString("hex")])).rows[0].id;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL("**/team/setup-2fa");
    await page.getByTestId("totp-secret").waitFor();
    await page.getByLabel("6-digit code").fill(totp((await page.getByTestId("totp-secret").getAttribute("data-secret"))!));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await page.waitForURL(`${APP}/team`);

    await page.goto(`${APP}/team/orders`);
    const order = page.locator("li", { hasText: `E2E Order ${run}` }).first();
    await expect.poll(() => order.getByTestId("order-step").textContent()).toContain("Next: MioDio's signature");
    await order.getByText(`They ticked ${BOXES.length} boxes`).click();
    expect(await order.textContent()).toContain(BOXES[2]);
    await savePicture(page, { path: join(SHOTS, "team-orders.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await savePicture(page, { path: join(SHOTS, "team-orders-phone.png"), fullPage: true });
    await order.getByRole("button", { name: "Sign for MioDio" }).click();
    await expect.poll(() => order.getByTestId("order-step").textContent(), { timeout: 20_000 }).toContain("signed by both sides");
    const q = (await db.query("select countersignature_id as id from public.quotes where id = $1", [quoteId])).rows[0];
    expect(q.id).toBe(counter);

    // The work: start it, then send the ready notice with a preview.
    await page.goto(`${APP}/team/quotes/${quoteId}`);
    const steps = page.getByTestId("order-steps");
    await steps.getByRole("button", { name: "Start work" }).click();
    await steps.getByText(/Work started/).waitFor();
    await steps.getByLabel("Link to the preview").fill("https://preview.example.test/work");
    await steps.getByRole("button", { name: "Send the ready notice" }).click();
    await steps.getByText(/Ready notice sent/).waitFor();
    await steps.screenshot({ path: join(SHOTS, "team-order-steps-phone.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.goto(`${APP}/team/settings`);
    await savePicture(page, { path: join(SHOTS, "team-settings-phone.png"), fullPage: true });
    await context.close();
  }, 90_000);

  it("the customer sees the work, then cancels: the rest stays due", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addCookies([{ name: "miodio_proposal", value: token, domain: new URL(APP).hostname, path: `/o/${code}` }]);
    const page = await context.newPage();
    await page.goto(`${APP}/o/${code}`);
    const card = page.getByTestId("order-life");
    expect(await card.getByRole("link", { name: "See your work" }).getAttribute("href")).toBe("https://preview.example.test/work");
    await card.getByText("Cancel this order").click();
    expect(await card.innerText()).toMatch(/Work on this order started on .+\. If you cancel now, there is no refund, and the remaining balance of \$1,000\.00 is due by .+\./);
    await savePicture(page, { path: join(SHOTS, "order-cancel-phone.png"), fullPage: true });
    await card.getByRole("button", { name: "Cancel my order" }).click();
    await expect.poll(() => page.getByTestId("signed-note").textContent(), { timeout: 20_000 }).toContain("You cancelled this order.");
    expect(await card.innerText()).toContain("$1,000.00 is due by");
    await savePicture(page, { path: join(SHOTS, "order-cancelled-phone.png"), fullPage: true });
    await context.close();
  }, 60_000);
});
