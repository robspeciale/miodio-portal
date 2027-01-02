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
//   * a partner picks their own code: a taken one is refused while typing,
//     with free ones to pick, and "Your referrals" can be searched, sorted
//     and filtered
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
      await page.waitForTimeout(400); // the side menu slides away on a phone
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

  it("a partner chooses a code, and searches, sorts and filters their referrals", async () => {
    // Six more people, in different places and states. "Robin" is the oldest.
    await db.query("update public.referrals set created_at = now() - interval '60 days' where referrer_id = $1", [partnerId]);
    await db.query("update public.organizations set billing_address = '{\"city\":\"Tampa\"}' where id = $1", [orgs.friend]);
    for (const [i, [name, city, org, status]] of ([
      ["Ana", "Orlando", "lead", "active"], ["Ben", "Sanford", "lead", "active"], ["Carla", "Miami", "client", "active"],
      ["Dev", "Orlando", "lead", "held"], ["Elena", "Ocala", "lead", "ended"], ["Farah", "Naples", "client", "active"],
    ] as const).entries()) {
      const id = (await one("insert into public.organizations (name, status, billing_address) values ($1, $2, $3) returning id",
        [`${name} Co ${tag}`, org, JSON.stringify({ city })])).id;
      await db.query(`insert into public.referrals (referrer_id, org_id, attribution, status, held_reason, rule_id, first_name, created_at)
        select $1, $2, 'link', $3, case when $3 = 'held' then 'same_domain' end, id, $4, now() - $5 * interval '5 days' from public.reward_rules where scope = 'partner_default' and retired_at is null`,
        [partnerId, id, status, name, i + 1]);
    }

    const page = await signIn("partner");
    await page.goto(`${APP}/partner`);
    // The dashboard lists the latest five only, with a link to all of them.
    const all = page.getByRole("link", { name: "See all 7 referrals" });
    await all.waitFor();
    expect(await page.getByText("Ana ·").count()).toBe(1);
    expect(await page.getByText("Farah ·").count()).toBe(0);
    await shoot(page, "partner-dashboard-latest");

    // Choosing a code: the customer's own code is taken, in any case.
    const clientCode = (await one("select c.code from public.referral_codes c join public.referrers r on r.id = c.referrer_id where r.org_id = $1 and c.is_primary", [orgs.client])).code;
    await page.getByRole("button", { name: "Change my code" }).click();
    const box = page.getByLabel("Your new code");
    const save = page.getByRole("button", { name: "Save my new code" });
    await page.getByText("This is your code now.").waitFor();
    await page.getByText("You can change your code 3 more times").waitFor();
    expect(await save.isDisabled()).toBe(true);
    await box.fill("miodio-deals");
    await page.getByText("This code is not allowed.").waitFor();
    await box.fill(clientCode.toUpperCase());
    await page.getByText("Already taken", { exact: true }).waitFor();
    expect(await save.isDisabled()).toBe(true);
    await shoot(page, "code-taken");
    // A suggestion fills the box; the links show it before it is saved.
    await page.getByText("These are free:").locator("..").getByRole("button").first().click();
    await page.getByText("Available", { exact: true }).waitFor();
    const mine = `pat-${tag}`;
    await box.fill(mine);
    await page.getByText("Available", { exact: true }).waitFor();
    await page.getByText(`https://miodiollc.com/?ref=${mine}`).waitFor();
    // The notice about dropped codes, and its tick box, before saving.
    await page.getByText(/^If you stop using this code or leave the program/).waitFor();
    const accept = page.getByRole("checkbox", { name: "I have read this and I accept it." });
    expect(await accept.isChecked()).toBe(false);
    await page.getByText(/Please update or remove old posts that share this code/).waitFor();
    await shoot(page, "code-available");
    await accept.check();
    const promise = page.getByRole("checkbox", { name: /^This code does not use another person's name/ });
    expect(await promise.isChecked()).toBe(false);
    await promise.check();
    await save.click();
    await page.getByText(`Your new code is ${mine}.`).waitFor();
    await page.getByText(/^Please update or remove old posts that share this code/).waitFor();
    const codes = (await db.query("select code, is_primary from public.referral_codes where referrer_id = $1 order by is_primary", [partnerId])).rows;
    expect(codes).toHaveLength(2);                                   // the old one still works
    expect(codes[1]).toEqual({ code: mine, is_primary: true });
    const proof = await one("select notice_text, user_agent from private.referral_code_changes where referrer_id = $1", [partnerId]);
    expect(proof.notice_text).toMatch(/^If you stop using this code/);
    expect(proof.user_agent).toMatch(/Chrome/);

    // The code they dropped can be kept away from everyone, for good.
    await page.getByRole("heading", { name: "Codes you stopped using" }).waitFor();
    const dropped = page.getByTestId("never-reuse").getByRole("listitem");
    await dropped.getByText("Never reuse this code").click();
    await dropped.getByRole("button", { name: "Send my request" }).click();
    await dropped.getByText("Please choose a reason.").waitFor();
    await dropped.getByText("It's my business name").click();
    await dropped.getByText("Please choose a reason.").waitFor({ state: "detached" }); // an old error goes away
    await dropped.getByText("It's my brand, product or trademark").click();
    await dropped.getByLabel("Details (optional)").fill("Pat Reviews is my channel.");
    await shoot(page, "never-reuse");
    await dropped.getByRole("button", { name: "Send my request" }).click();
    await dropped.getByText(/We are checking your request/).waitFor();

    // A code that looks like a brand waits for the team; the code stays.
    await page.getByRole("button", { name: "Change my code" }).click();
    await box.fill(`nike-${tag}`);
    await page.getByText(/^This looks like a brand/).waitFor();
    await accept.check();
    await promise.check();
    await shoot(page, "code-brand");
    await save.click();
    await page.getByText(/may be a name or a brand, so we check it first/).waitFor();
    await page.getByText(`https://miodiollc.com/?ref=${mine}`).first().waitFor();

    // The full list.
    await all.click();
    await page.getByRole("heading", { name: "Your referrals", level: 1 }).waitFor();
    await page.getByRole("button", { name: "Change my code" }).waitFor();
    const table = page.getByTestId("partner-referrals");
    const names = async () => (await table.locator("tbody tr td:first-child .font-medium").allTextContents()) as string[];
    expect(await names()).toEqual(["Ana", "Ben", "Carla", "Dev", "Elena", "Farah", "Robin"]);   // newest first
    await table.getByText("$500.00 on hold").waitFor();
    await table.getByText("$250.00 payable").waitFor();
    await shoot(page, "referrals-table");
    await table.getByRole("button", { name: "Your reward" }).click();
    await table.getByRole("button", { name: "Your reward" }).click();
    expect((await names())[0]).toBe("Robin");                        // the biggest reward first
    await table.getByRole("searchbox").fill("orlando");
    expect((await names()).sort()).toEqual(["Ana", "Dev"]);
    await table.getByRole("combobox", { name: /^Status/ }).selectOption("Under review");
    expect(await names()).toEqual(["Dev"]);
    await table.getByText("1 of 7").waitFor();
    await table.getByRole("searchbox").fill("");
    await table.getByRole("combobox", { name: /^Status/ }).selectOption("All");
    await table.getByRole("combobox", { name: /^Reward/ }).selectOption("On hold");
    expect(await names()).toEqual(["Robin"]);
    await shoot(page, "referrals-filtered");
    await page.context().close();

    // Someone who is not a partner has no list.
    const other = await signIn("member");
    await other.goto(`${APP}/partner/referrals`);
    await other.waitForURL(`${APP}/partner`);
    await other.context().close();
  }, 90_000);

  it("closing an account shows the credit and the warning, and needs its own confirmation", async () => {
    const credit = (await one("insert into public.credits (org_id, kind, amount_cents) values ($1, 'referral', 12500) returning id", [orgs.client])).id;
    const page = await signIn("owner");
    await page.goto(`${APP}/account/close`);
    const section = page.getByTestId("close-client");
    await section.getByText("$125.00").first().waitFor();
    await section.getByText(/^If you stop using this code or leave the program.*Please update or remove old posts/).waitFor();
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
    // Two codes the partner dropped more than 90 days ago: a general word,
    // and one that looks like a name (the database blocked it).
    const word = `growfast-${tag}`, named = `janesmith-${tag}`;
    await db.query(`insert into public.referral_codes (code, referrer_id, is_primary, review_from, reuse, name_like)
      values ($1, $3, false, now() - interval '2 days', null, false), ($2, $3, false, now() - interval '1 day', 'blocked', true)`, [word, named, partnerId]);
    await page.goto(`${APP}/team/affiliates/program`);
    const row = page.getByRole("listitem").filter({ hasText: `Harbor Cleaning ${tag}` }).filter({ hasText: "Closed by the account holder" });
    await row.waitFor();
    await shoot(page, "team-program");
    await row.getByRole("button", { name: "Mark as finished" }).click();
    await row.getByText(/^Finished/).waitFor();
    // Denied with a reason, approved after a tick.
    const chosen = page.getByTestId("chosen-codes").getByRole("listitem").filter({ hasText: `nike-${tag}` });
    await chosen.getByText("Matches a well-known brand").waitFor();
    await chosen.getByLabel("Reason they will read").fill("This is Nike's name.");
    await chosen.getByRole("button", { name: "Deny" }).click();
    await chosen.waitFor({ state: "detached" });
    const request = page.getByTestId("code-requests").getByRole("listitem").filter({ hasText: "Pat Reviews is my channel." });
    await request.getByRole("checkbox").check();
    await request.getByRole("button", { name: "Approve" }).click();
    await request.waitFor({ state: "detached" });
    const states = (await db.query("select reuse from public.referral_codes where referrer_id = $1 and reuse = 'banned'", [partnerId])).rows;
    expect(states).toHaveLength(1);
    const code = (text: string) => page.getByTestId("dropped-codes").getByRole("listitem").filter({ hasText: text });
    const reuse = async (text: string) => (await one("select reuse from public.referral_codes where code = $1", [text])).reuse;
    await code(named).getByText("Blocked: it looks like a name or a brand").waitFor();
    // Release needs the tick.
    await code(word).getByRole("button", { name: "Release" }).click();
    expect(await reuse(word)).toBeNull();
    await code(word).getByRole("checkbox").check();
    await code(word).getByRole("button", { name: "Release" }).click();
    await code(word).getByText("Released: anyone can take it").waitFor();
    expect(await reuse(word)).toBe("released");
    await code(word).getByRole("button", { name: "Keep blocked" }).click();
    await code(word).getByText("Blocked", { exact: true }).waitFor();
    expect(await reuse(word)).toBe("blocked");
    // Taking a code away at once.
    await page.getByLabel("Code", { exact: true }).fill(`pat-${tag}`);
    await page.getByLabel("New code (optional)").fill(`better-${tag}`);
    await page.getByLabel("Reason they will read").last().fill("Too close to another partner.");
    await page.getByRole("button", { name: "Take this code away" }).click();
    await page.getByText("Done").last().waitFor();
    expect((await one("select code from public.referral_codes where referrer_id = $1 and is_primary", [partnerId])).code).toBe(`better-${tag}`);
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
