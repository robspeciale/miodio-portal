// End-to-end check of buying a Strategy Session on its own page, in a real
// browser, on a phone and a desktop:
//   * the preparation pop-up opens before paying, keeps what they typed when
//     it is closed, and unlocks its box only at the end with every answer;
//   * the same price for bank and card, and the time list only for card;
//   * the documents open as a PDF before signing, every box is asked for, and
//     the exact words, times and agreement are saved;
//   * after the bank payment clears: pick a time, and it is booked.
// Stripe's own page is not opened here (tests/session-orders.test.ts has the
// payments). Run the portal as portal-order.test.ts says, plus
// NODE_OPTIONS="--import ./tests/e2e/pretend-google.mjs" and the two
// GOOGLE_CALENDAR_ values, and this file with E2E_STRIPE=1.
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seal } from "@/lib/crypto/seal";
import { readVaultPublicKey } from "@/lib/vault/keys";
import { savePicture } from "./picture";

vi.mock("server-only", () => ({}));

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = join(__dirname, "../../.shots");
// Playwright is preinstalled, not a project dependency: a loose stand-in.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;

// A pretend Google with an empty calendar that says yes to every new event.
const pretendGoogle = (): Server => createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const url = new URL(req.url!, "http://pretend");
  const answer = url.pathname === "/token" ? { access_token: "access", expires_in: 3600 }
    : req.method === "GET" && url.pathname.endsWith("/events") ? { items: [] }
    : { ...(req.method === "POST" ? JSON.parse(body) : {}), status: "confirmed", hangoutLink: "https://meet.google.com/abc-defg-hij" };
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
});

describe.skipIf(!SUPABASE_URL || !process.env.E2E_STRIPE)("buying a Strategy Session", () => {
  let db: Client, browser: Browser, server: Server, host = "", saved: unknown;

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    server = pretendGoogle();
    await new Promise<void>((resolve) => server.listen(8790, "127.0.0.1", resolve));
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    // A host with a connected calendar, open every weekday from 9 to 5.
    const admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({ email: `e2e-host-${Date.now()}@example.test`, password: "E2e-password-123", email_confirm: true });
    if (error) throw error;
    host = data.user.id;
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'admin', $2, 'Alex Admin')", [host, data.user.email]);
    const key = readVaultPublicKey();
    await db.query("insert into public.calendar_connections (user_id, google_email, sealed, sealed_key) values ($1, 'host@example.test', $2, $3)",
      [host, JSON.stringify(seal("refresh", key.publicKey, `miodio-calendar/user:${host}`)), key.fingerprint]);
    saved = (await db.query("select value from public.settings where key = 'booking_calendar'")).rows[0].value;
    const hours = Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, [[540, 1020]]]));
    await db.query("update public.settings set value = jsonb_set(value, '{hours}', $1) where key = 'booking_calendar'", [JSON.stringify(hours)]);
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await db?.query("update public.settings set value = $1 where key = 'booking_calendar'", [JSON.stringify(saved)]).catch(() => {});
    await db?.query("delete from public.calendar_connections where user_id = $1", [host]).catch(() => {});
    await db?.end();
    server?.close();
  });

  it.each([["phone", 390, 844], ["desktop", 1440, 900]] as const)("prepares, sees both prices, and books once the bank payment cleared, %s", async (size, width, height) => {
    const code = randomBytes(16).toString("hex"), email = `e2e-session-${size}-${Date.now()}@example.test`;
    const id = (await db.query("insert into public.session_orders (code, channel) values ($1, 'website') returning id", [code])).rows[0].id;
    const page = await (await browser.newContext({ viewport: { width, height }, timezoneId: "America/New_York" })).newPage();
    page.setDefaultTimeout(8_000);
    const shot = async (name: string, fullPage = true) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await savePicture(page, { path: join(SHOTS, `session-${name}-${size}.png`), fullPage });
    };
    await page.goto(`${APP}/strategy-session/${code}`);
    await page.getByRole("link", { name: "Book a free Clarity Call" }).waitFor();
    await shot("open");

    await page.getByRole("radio", { name: /At your business/ }).check();
    await page.getByLabel("Address for the session").fill("1 Main St, Tampa, FL 33601");
    await page.getByLabel("Your full name").fill("Pat Lee");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Business's legal name").fill("Lee Plumbing LLC");
    await page.getByLabel("Type of business").fill("a Florida limited liability company");
    await page.getByLabel("Business address").fill("1 Main St, Tampa, FL 33601");
    await page.getByLabel("Your title").fill("Owner");
    await page.getByRole("radio", { name: /^Card/ }).check();
    expect(await page.getByTestId("session-boxes").getByRole("checkbox").count()).toBe(3);
    await expect.poll(() => page.getByTestId("session-total").textContent()).toBe("$2,500");
    expect(await page.getByTestId("session-time").locator("option").count()).toBeGreaterThan(5);
    await shot("card");
    await page.getByRole("radio", { name: /^Bank account/ }).check();
    await expect.poll(() => page.getByTestId("session-total").textContent()).toBe("$2,500");
    expect(await page.getByTestId("session-time").count()).toBe(0);

    // The documents, filled in, in a new tab.
    const answer = page.context().waitForEvent("response", (r: { url(): string }) => r.url().endsWith("/documents"));
    await page.getByRole("button", { name: "Open my documents (PDF)" }).click();
    const pdf = await answer;
    expect([pdf.status(), pdf.request().method(), pdf.headers()["content-type"]]).toEqual([200, "POST", "application/pdf"]);

    // Every box starts empty. Pressing the button first opens the preparation page.
    const boxes = page.getByTestId("session-boxes").getByRole("checkbox");
    expect(await boxes.count()).toBe(4); // the bank's authorization as well
    for (let i = 0; i < 4; i++) { expect(await boxes.nth(i).isChecked()).toBe(false); await boxes.nth(i).check(); }
    await page.getByLabel("Type your full name to sign").fill("Pat Smith");
    await page.getByRole("button", { name: "Sign and pay $2,500" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await shot("prep-top", false);
    const box = dialog.getByRole("checkbox");
    await dialog.locator("textarea").nth(0).fill("Calling people back. Half of them have moved on.");
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Open the preparation page" }).click();
    expect(await dialog.locator("textarea").nth(0).inputValue()).toContain("Calling people back");
    await dialog.getByTestId("prep-scroll").evaluate((el: HTMLElement) => el.scrollTo(0, el.scrollHeight));
    expect(await box.isDisabled()).toBe(true); // at the end, but not answered yet
    await dialog.locator("textarea").nth(1).fill("Gmail and QuickBooks");
    await dialog.locator("textarea").nth(2).fill("A clear first step");
    await box.check();
    await shot("prep-end", false);
    await dialog.getByRole("button", { name: "I'm ready" }).click();
    await page.getByText("Done. You've read the preparation page.").waitFor();
    const prep = (await db.query("select prep from public.session_orders where id = $1", [id])).rows[0].prep;
    expect(prep.answers).toHaveLength(3);
    await shot("bank");

    // Another name is not their signature. Then it is saved (Stripe's page can't open here).
    await page.getByRole("button", { name: "Sign and pay $2,500" }).click();
    await page.getByText("Please tick every box and type your full name").waitFor();
    await page.getByLabel("Type your full name to sign").fill("pat lee");
    await page.getByRole("button", { name: "Sign and pay $2,500" }).click();
    await page.getByText("That didn't work, and nothing was charged.").waitFor({ timeout: 20_000 });
    const signed = (await db.query("select terms, business, agreement from public.session_orders where id = $1", [id])).rows[0];
    expect(signed.business).toEqual({ title: "Owner", company: "Lee Plumbing LLC", entity: "a Florida limited liability company", address: "1 Main St, Tampa, FL 33601" });
    expect(signed.terms).toMatchObject({ signature: "pat lee", language: "en", totalCents: 250_000 });
    expect(signed.terms.boxes).toHaveLength(4);
    for (const b of signed.terms.boxes) expect(signed.agreement).toContain(b.text);

    // The bank payment (as Stripe's messages would change it).
    const show = async (sql: string) => { await db.query(sql, [id]); await page.reload(); };
    await show("update public.session_orders set bank_failed_at = now() where id = $1");
    await page.getByText("Your last bank payment didn't go through").waitFor();
    await db.query(`update public.session_orders set place = 'onsite', address = '1 Main St, Tampa, FL 33601', name = 'Pat Lee', email = $2, method = 'bank',
      time_zone = 'America/New_York', bank_failed_at = null, status = 'clearing' where id = $1`, [id, email]);
    await page.reload();
    await page.getByText("Your bank payment is on its way").waitFor();
    await shot("clearing");
    await db.query("select public.session_order_company($1)", [id]);
    await show(`select public.session_order_paid($1, '[{"offer_id": null, "description": "Strategy Session, onsite", "amount_cents": 150000, "is_expense": false}]')`);
    await page.getByText("You're paid. Pick your time").waitFor();
    await page.getByTestId("session-time").selectOption({ index: 3 });
    await shot("paid");
    await page.getByRole("button", { name: "Book this time" }).click();
    await page.getByText("Your session is booked").waitFor({ timeout: 20_000 });
    await shot("booked");
    const now = (await db.query("select o.status, b.status as booking, b.paid_at is not null as paid from public.session_orders o join public.bookings b on b.id = o.booking_id where o.id = $1", [id])).rows[0];
    expect(now).toEqual({ status: "booked", booking: "confirmed", paid: true });
  }, 90_000);
});
