// "Order something new" in a real browser, against the running portal and a
// full local Supabase: a customer picks from the price list, sees the total
// move, sends the order and lands on the agreement to sign; something that
// isn't on the list goes to the team; a message reaches a person, without AI;
// and an old chat can be read back. At phone and desktop width.
// The price list only shows where Stripe is set up, so the portal must run
// with the three STRIPE_ variables (any test value: nothing here calls Stripe)
// and PAY_URL=http://127.0.0.1:3000, and this file with E2E_STRIPE=1. Skipped otherwise, also in GitHub's checks.
import { randomBytes } from "node:crypto";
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
// Playwright is preinstalled, not a project dependency: a loose stand-in.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;

describe.skipIf(!SUPABASE_URL || !process.env.E2E_STRIPE).each([["phone", 390, 844], ["desktop", 1440, 900]] as const)("ordering in the portal, %s", (size, width, height) => {
  const email = `e2e-new-order-${size}-${Date.now()}@example.test`;
  let db: Client, browser: Browser, page: Browser, org = "", chat = "";
  const one = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows[0];

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    const admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    org = (await one("insert into public.organizations (name, status) values ('Diaz Plumbing', 'client') returning id")).id;
    await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner')", [org, data.user.id]);
    await db.query("insert into public.profiles (user_id, display_name) values ($1, 'Ana Diaz')", [data.user.id]);
    await db.query(`insert into public.countersignatures (image_png, sha256, adoption_text)
      values ('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', $1, 'I adopt this image as my signature for testing.')`, [randomBytes(32).toString("hex")]);
    // A chat from before they had a login, under another (nameless) visitor.
    await db.query("insert into public.intake_sessions (contact_email, transcript) values ($1, $2)", [email, JSON.stringify([
      { role: "user", text: "My phone rings all day, can you help?", at: "2026-12-20T15:00:00Z" }, { role: "assistant", text: "Yes. What do most callers ask?", at: "2026-12-20T15:00:05Z" }])]);
    // And one they had here, where the AI put an order together.
    chat = (await one("insert into public.intake_sessions (user_id, org_id, email, transcript) values ($1, $2, $3, $4) returning id", [data.user.id, org, email, JSON.stringify([
      { role: "user", text: "Text every new lead back right away", at: "2027-01-01T15:00:00Z" },
      { role: "assistant", text: "That's an AI Fiber. I've put it in your order, with the setup of your AI account.", at: "2027-01-01T15:00:05Z",
        order: { lines: [{ offer: "fiber_web_leads", quantity: 1 }, { offer: "ai_setup", quantity: 1 }], unlisted: [], checks: [], bots: [] } }])])).id;
    browser = await chromium.launch();
    page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
  }, 60_000);
  afterAll(async () => { await browser?.close(); await db?.end(); });

  const more = (name: string) => page.getByRole("button", { name: `One more: ${name}`, exact: true });
  const shot = (name: string, fullPage = true) => savePicture(page, { path: join(SHOTS, `portal-order-${name}-${size}.png`), fullPage });

  it("is on the dashboard, and the total moves as they pick", async () => {
    await shot("home");
    await page.locator("main").getByRole("link", { name: "Order something new" }).click();
    await page.getByRole("heading", { name: "Order something new", level: 1 }).waitFor();
    await more("AI Fiber: website leads into your CRM").click();
    await more("AI Fiber: late invoice reminders").click();
    await expect.poll(() => page.getByTestId("order-total").textContent()).toBe("$2,000");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot("list");
  }, 60_000);

  it("something that isn't on the list goes to the team first", async () => {
    await page.getByLabel("Something that isn't on the list").fill("A robot for our warehouse");
    await page.getByRole("button", { name: "Add to my order" }).click();
    await page.getByText("The team prices this one first").waitFor();
    await shot("to-price");
    await page.getByRole("button", { name: "Send to the team for a price" }).click();
    await page.getByText("Sent. The team has your order").waitFor();
    expect(await one("select kind, channel, unlisted from public.orders where org_id = $1", [org])).toEqual({ kind: "needs_price", channel: "portal", unlisted: ["A robot for our warehouse"] });
    await page.getByRole("button", { name: "Clear my order" }).click();
  }, 60_000);

  it("a message reaches a person, and the AI stays out", async () => {
    await page.getByRole("button", { name: "Send a message" }).click();
    await page.getByLabel("What would you like to ask?").fill("Can somebody call me?");
    await page.getByRole("button", { name: "Send to the team", exact: true }).click();
    await page.getByRole("link", { name: "Open the conversation" }).waitFor();
    expect(await one("select assistant_on from public.threads where org_id = $1", [org])).toEqual({ assistant_on: false });
  }, 60_000);

  it("reads back a chat from before they had a login", async () => {
    await page.getByRole("link", { name: "My phone rings all day, can you help?" }).click();
    await page.getByText("Yes. What do most callers ask?").waitFor();
    await shot("old-chat");
    await page.getByRole("link", { name: "Order something new" }).last().click();
    await page.getByRole("heading", { name: "Order something new", level: 1 }).waitFor();
  }, 60_000);

  it("an earlier chat goes on where it stopped, with the order the AI made", async () => {
    await page.goto(`${APP}/new-work?chat=${chat}`);
    await page.getByText("I've put it in your order").waitFor();
    expect(await page.getByTestId("order-total").textContent()).toBe("$1,250");
    await shot("chat", false);
    await page.getByRole("button", { name: "Start a new chat" }).click();
    await page.getByText("Nothing in your order yet.").waitFor();
  }, 60_000);

  it("the order goes straight to the agreement to sign", async () => {
    await more("MioDio Command Center Starter").click();
    // The proposal lists the bots by name, so they pick them first, 5 at most.
    expect(await page.getByRole("button", { name: "Review and sign" }).isDisabled()).toBe(true);
    const bots = page.getByTestId("bots").getByRole("checkbox");
    for (let i = 0; i < 5; i++) await bots.nth(i).check();
    expect(await bots.nth(5).isDisabled()).toBe(true);
    await shot("bots");
    await page.getByRole("button", { name: "Review and sign" }).click();
    await page.getByLabel("Your title").fill("Owner");
    await page.getByLabel("Type of company").fill("a Florida limited liability company");
    await page.getByLabel("Company address").fill("1 Main St, Tampa, FL 33602");
    await shot("details");
    await page.getByRole("button", { name: "Review and sign" }).click();
    await page.waitForURL(/\/o\//, { timeout: 30_000 });
    await shot("agreement");
    expect(await one("select o.channel, o.total_cents::int as total, q.signer_name, q.client_legal_name from public.orders o join public.quotes q on q.id = o.quote_id where o.org_id = $1", [org]))
      .toEqual({ channel: "portal", total: 250000, signer_name: "Ana Diaz", client_legal_name: "Diaz Plumbing" });
  }, 60_000);
});
