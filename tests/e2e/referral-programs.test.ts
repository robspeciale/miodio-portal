// End-to-end proof of the two referral programs' terms, in a real browser
// (Chromium via Playwright), against a full local Supabase and the running
// portal.
//
// What it proves:
//   * customers: no link before the terms are accepted; the box starts
//     unticked; after the Owner accepts, the link shows and the acceptance is
//     saved with its version, words and address; there is no cash anywhere
//   * partners: the application needs the terms; an approved partner picks
//     cash or credit for each reward, and cash opens only after the W-9
//   * closing an account: the unused balance and the warning first, then a
//     separate confirmation; only then does the credit end
//   * the team sees the closing and can finish it
//   * a referral code typed at sign-up is remembered
// It saves pictures under .shots/ for a person to look at.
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

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = join(__dirname, "../../.shots");
const PASSWORD = "E2e-password-123";
const SCALE = Number(process.env.E2E_SCALE ?? 1);

// Playwright is not a project dependency, so its types are loose here.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

// An authenticator-app code (RFC 6238 TOTP), as in tests/e2e/team.test.ts.
function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/[=\s]/g, "").toUpperCase()].map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  return String((hmac.readUInt32BE(hmac[19] & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

describe.skipIf(!SUPABASE_URL)("the referral programs, end to end in a browser", () => {
  const run = Date.now();
  const tag = String(run).slice(-5); // keeps company names unique but short
  const email = (who: string) => `e2e-ref-${who}-${run}@example.test`;
  const ids: Record<string, string> = {};
  const orgs: Record<string, string> = {};
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let partnerId = "";

  const one = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows[0];

  async function open(width = 1440): Promise<Page> {
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: SCALE, colorScheme: "dark" });
    await context.addCookies([{ name: "theme", value: "dark", url: APP }]);
    return context.newPage();
  }
  async function signIn(who: string, width = 1440): Promise<Page> {
    const page = await open(width);
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email(who));
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((url: URL) => !url.pathname.startsWith("/sign-in"));
    return page;
  }
  // A full-page picture on a desktop and on a phone, without sideways scrolling.
  async function shoot(page: Page, name: string) {
    for (const [size, width] of [["desktop", 1440], ["phone", 390]] as const) {
      await page.setViewportSize({ width, height: 900 });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(wide, `${name} on a ${size} scrolls sideways`).toBeLessThanOrEqual(0);
      await page.evaluate(() => window.scrollTo(0, 0)); // the sticky menu belongs at the top
      await savePicture(page, { path: join(SHOTS, `ref-${name}-${size}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  // A reward for the partner, from a made-up paid invoice.
  async function reward(n: number, cents: number, status: "pending" | "payable") {
    const invoice = (await one(`insert into public.invoices (org_id, stripe_invoice_id, status, total_cents, amount_paid_cents, paid_at)
      values ($1, $2, 'paid', $3, $3, now()) returning id`, [orgs.friend, `in_ref_${run}_${n}`, cents * 10])).id;
    const item = (await one(`insert into public.invoice_items (invoice_id, org_id, stripe_line_id, amount_cents)
      values ($1, $2, $3, $4) returning id`, [invoice, orgs.friend, `il_ref_${run}_${n}`, cents * 10])).id;
    await db.query(`insert into public.reward_earnings (referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id,
        rate_kind, base_cents, amount_cents, status, form, payable_at)
      select f.id, f.referrer_id, f.org_id, $2, $3, f.rule_id, (select id from public.reward_rates where rule_id = f.rule_id and offer_id is null),
        'percent', $4, $5, $6, case when $6 = 'payable' then 'cash' end, now() + interval '20 days'
      from public.referrals f where f.referrer_id = $1`, [partnerId, invoice, item, cents * 10, cents, status]);
  }

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    for (const who of ["owner", "member", "partner", "boss"]) {
      const { data, error } = await admin.auth.admin.createUser({ email: email(who), password: PASSWORD, email_confirm: true });
      if (error) throw error;
      ids[who] = data.user.id;
    }
    for (const [key, name] of [["client", "Harbor Cleaning"], ["friend", "Pelican Pest"]]) {
      orgs[key] = (await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`${name} ${tag}`])).id;
    }
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'member')", [orgs.client, ids.owner, ids.member]);
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'superadmin', $2, 'Alex Boss')", [ids.boss, email("boss")]);
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await db?.end();
  });

  it("a customer's Owner accepts the terms before there is a link", async () => {
    const member = await signIn("member");
    await member.goto(`${APP}/refer`);
    await member.getByText("Ask your company's Owner").waitFor();
    await member.context().close();

    const page = await signIn("owner");
    await page.goto(`${APP}/refer`);
    const box = page.getByRole("checkbox", { name: /I have read and agree to the MioDio Customer Referral Terms/ });
    await box.waitFor();
    expect(await box.isChecked()).toBe(false);
    expect(await page.getByRole("heading", { name: "Your link and code" }).count()).toBe(0);
    await page.getByRole("region", { name: "MioDio Customer Referral Terms" }).getByText("2027-01-referral").first().waitFor();
    await shoot(page, "customer-terms");
    await box.check();
    await page.getByRole("button", { name: "Accept and join" }).click();
    await page.getByRole("heading", { name: "Your link and code" }).waitFor();
    expect(await page.getByText(/bank account|W-9|cash payout/i).count()).toBe(0);
    await shoot(page, "customer-joined");
    const saved = await one("select terms_version, checkbox_text, user_agent from private.program_acceptances where org_id = $1", [orgs.client]);
    expect(saved.terms_version).toBe("2027-01-referral");
    expect(saved.checkbox_text).toMatch(/^I have read and agree to the MioDio Customer Referral Terms\./);
    expect(saved.user_agent).toMatch(/Chrome/);
    await page.context().close();
  }, 60_000);

  it("a partner applies with the terms, then picks cash or credit for each reward", async () => {
    const page = await signIn("partner");
    await page.goto(`${APP}/partner`);
    await page.getByLabel("Your name").fill("Pat Partner");
    await page.getByLabel(/Brand or business name/).fill("Pat Reviews");
    const box = page.getByRole("checkbox", { name: /MioDio Partner Program Terms/ });
    expect(await box.isChecked()).toBe(false);
    await shoot(page, "partner-apply");
    await box.check();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await page.getByText("waiting for review").waitFor();

    // The team approves (its own screen is tested elsewhere), and two rewards arrive.
    const application = (await one("select id from public.partner_applications where user_id = $1", [ids.partner])).id;
    await db.query("begin");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: ids.boss, role: "authenticated", aal: "aal2" })]);
    await db.query("select public.partner_review_application($1, 'approve')", [application]);
    await db.query("commit");
    partnerId = (await one("select id from public.referrers where user_id = $1 and type = 'partner'", [ids.partner])).id;
    await db.query(`insert into public.referrals (referrer_id, org_id, attribution, status, rule_id, first_name)
      select $1, $2, 'link', 'active', id, 'Robin' from public.reward_rules where scope = 'partner_default' and retired_at is null`, [partnerId, orgs.friend]);
    await reward(1, 25_000, "payable");
    await reward(2, 50_000, "pending");

    await page.goto(`${APP}/partner`);
    await page.getByRole("heading", { name: "Your link and code" }).waitFor();
    // The made-up invoice lines have no catalog name; the list must still say they bought something.
    await page.getByText(/Made a purchase/).waitFor();
    expect(await page.getByText(/Nothing bought yet/).count()).toBe(0);
    await page.getByText("Ready words you can use").click();
    await page.getByText("“Ad: I'm a MioDio partner and earn a commission if you buy through my link.”").waitFor();

    // Cash is closed until the W-9 is signed. No bank button either.
    const choices = page.getByText(/^Cash or credit\? Now:/);
    await choices.first().click();
    const cash = page.getByRole("radio", { name: /^Cash/ }).first();
    expect(await cash.isDisabled()).toBe(true);
    expect(await page.getByRole("link", { name: /bank account/ }).count()).toBe(0);
    await shoot(page, "partner-dashboard");

    await page.getByText("W-9 tax form", { exact: true }).click();
    await page.getByLabel("Name (as shown on your income tax return)").fill("Pat Partner");
    await page.getByLabel("Address", { exact: true }).fill("1 Main St");
    await page.getByLabel("City", { exact: true }).fill("Orlando");
    await page.getByLabel("State (2 letters)").fill("FL");
    await page.getByLabel("ZIP code").fill("32801");
    await page.getByLabel("Tax ID (9 digits)").fill("123456789");
    await page.getByRole("checkbox", { name: /Under penalties of perjury/ }).check();
    await page.getByLabel("Type your full name to sign").fill("Pat Partner");
    await page.getByRole("button", { name: "Sign and send W-9" }).click();
    await page.getByText("W-9 on file (tax ID ending 6789)").waitFor();

    await page.reload();
    await choices.first().click();
    expect(await cash.isDisabled()).toBe(false);
    await cash.check();
    await page.getByRole("button", { name: "Save choice" }).first().click();
    await page.getByText("Cash or credit? Now: Cash").waitFor();
    const picked = await one("select count(*)::int as n from public.reward_earnings where referrer_id = $1 and chosen_form = 'cash'", [partnerId]);
    expect(picked.n).toBe(1);
    await page.context().close();
  }, 90_000);

  it("closing an account shows the credit and the warning, and needs its own confirmation", async () => {
    const credit = (await one("insert into public.credits (org_id, kind, amount_cents) values ($1, 'referral', 12500) returning id", [orgs.client])).id;
    const page = await signIn("owner");
    await page.goto(`${APP}/account/close`);
    const section = page.getByTestId("close-client");
    await section.getByText("$125.00").first().waitFor();
    expect(await section.getByRole("checkbox").isChecked()).toBe(false);
    await shoot(page, "close");
    // Looking at the page closes nothing, and the button needs the tick.
    await section.getByRole("button", { name: "Close company account" }).click();
    expect((await one("select status from public.credits where id = $1", [credit])).status).not.toBe("void");
    await section.getByRole("checkbox").check();
    await section.getByRole("button", { name: "Close company account" }).click();
    await section.getByText(/You confirmed closing this account/).waitFor();
    expect((await one("select status from public.credits where id = $1", [credit])).status).toBe("void");
    const saved = await one("select balance_cents, warning_text from private.account_closings where org_id = $1", [orgs.client]);
    expect(Number(saved.balance_cents)).toBe(12_500);
    expect(saved.warning_text).toBeTruthy();
    await page.context().close();
  }, 60_000);

  it("the team sees the closing on the Program tab and finishes it", async () => {
    const page = await signIn("boss");
    await page.waitForURL("**/team/setup-2fa");
    const secretBox = page.getByTestId("totp-secret");
    await secretBox.waitFor();
    await page.getByLabel("6-digit code").fill(totp((await secretBox.getAttribute("data-secret"))!));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await page.waitForURL("**/account/recovery-codes**");
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await page.waitForURL(`${APP}/team`);
    await page.goto(`${APP}/team/affiliates/program`);
    const row = page.getByRole("listitem").filter({ hasText: `Harbor Cleaning ${tag}` }).filter({ hasText: "Closed by the account holder" });
    await row.waitFor();
    await shoot(page, "team-program");
    await row.getByRole("button", { name: "Mark as finished" }).click();
    await row.getByText(/^Finished/).waitFor();
    await page.context().close();
  }, 60_000);

  it("a code typed on the sign-up page is remembered", async () => {
    const page = await open();
    await page.goto(`${APP}/sign-up`);
    await page.getByText("Have a referral code?").click();
    await page.getByLabel("Referral code").fill("pat-reviews");
    await page.getByRole("button", { name: "Use this code" }).click();
    await page.getByText("Your referral code is saved.").waitFor();
    const jar = await page.context().cookies();
    expect(jar.find((c: { name: string }) => c.name === "miodio_refs")?.value).toMatch(/^pat-reviews\.[0-9a-z]+\.t$/);
    await shoot(page, "sign-up");
    await page.context().close();
  }, 30_000);
});
