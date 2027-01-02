// End-to-end proof of the booking calendar, in a real browser, against a
// full local Supabase, the running portal and a pretend Google Calendar.
//
// What it proves:
//   * an admin connects Google Calendar and paints the open hours;
//   * a visitor books a time on /book, and it lands in Google Calendar;
//   * times that are busy in Google Calendar are not offered;
//   * the visitor changes the time, and Google follows;
//   * the team sees the call, drags it to another time, and Google follows;
//   * a call moved inside Google Calendar moves in the portal too;
//   * whoever books is a lead at once, and gets into the portal only when the
//     team presses "Send portal invite"; then their plan and call are there;
//   * the visitor cancels: gone from Google, and the time is open again.
// Screenshots go to .shots/ (desktop and phone, dark and light).
//
// Skipped unless E2E_SUPABASE_URL is set. How to run it: see the top of
// tests/e2e/auth-flow.test.ts. The portal must run with GOOGLE_CALENDAR_CLIENT_ID
// and _SECRET set to anything and with tests/e2e/pretend-google.mjs loaded
// (see .github/workflows/ci.yml).
import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acceptTerms } from "./accept-terms";

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = join(__dirname, "../../.shots");
const PASSWORD = "E2e-password-123";
const HOUR = 3_600_000;
const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://127.0.0.1:54324";

// The newest email to an address, from Mailpit's API.
async function latestEmailHtml(to: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const { messages } = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json()) as { messages: { ID: string }[] };
    if (messages?.length) return ((await (await fetch(`${MAILPIT}/api/v1/message/${messages[0].ID}`)).json()) as { HTML: string }).HTML;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email arrived for ${to}`);
}

// Playwright is not a project dependency, so its types are not here.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

// Authenticator-app codes, as in tests/e2e/team.test.ts.
function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/[=\s]/g, "").toUpperCase()].map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, "0")).join("");
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)))).update(counter).digest();
  return String((hmac.readUInt32BE(hmac[19] & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// ---- the pretend Google: one calendar, kept in memory ----
type GoogleEvent = { id: string; status: string; summary?: string; start: { dateTime: string }; end: { dateTime: string }; attendees?: { email: string }[]; hangoutLink?: string };
const google = new Map<string, GoogleEvent>();
const bodyOf = async (req: IncomingMessage) => { let s = ""; for await (const part of req) s += part; return s; };
function pretendGoogle(): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url!, "http://pretend");
    const body = await bodyOf(req);
    const say = (status: number, json?: object) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(json ? JSON.stringify(json) : undefined); };
    if (url.pathname === "/token") {
      const idToken = `x.${Buffer.from(JSON.stringify({ email: "team-calendar@example.test" })).toString("base64url")}.x`;
      return say(200, { access_token: "access", expires_in: 3600, refresh_token: "refresh", id_token: idToken, scope: "openid email https://www.googleapis.com/auth/calendar.events.owned" });
    }
    if (url.pathname === "/revoke") return say(200, {});
    const id = url.pathname.split("/events/")[1];
    const event = id ? google.get(id) : undefined;
    if (id && !event) return say(404, {});
    if (req.method === "GET" && !id) {
      const [min, max] = [Date.parse(url.searchParams.get("timeMin")!), Date.parse(url.searchParams.get("timeMax")!)];
      return say(200, { items: [...google.values()].filter((e) => Date.parse(e.start.dateTime) < max && Date.parse(e.end.dateTime) > min) });
    }
    if (req.method === "POST") {
      const wanted = JSON.parse(body) as GoogleEvent;
      if (google.has(wanted.id)) return say(409, {});
      google.set(wanted.id, { ...wanted, status: "confirmed", hangoutLink: "https://meet.google.com/abc-defg-hij" });
      return say(200, google.get(wanted.id));
    }
    if (req.method === "PATCH") Object.assign(event!, JSON.parse(body));
    if (req.method === "DELETE") { event!.status = "cancelled"; return say(204); }
    say(200, event);
  });
}

describe.skipIf(!SUPABASE_URL)("booking calendar, end to end in a browser", () => {
  const run = Date.now();
  const adminEmail = `e2e-calendar-${run}@example.test`;
  const guestEmail = `e2e-guest-${run}@example.test`;
  let adminId = "";
  let auth: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;
  let server: Server;
  let team: Page;     // the admin's calendar page
  let visitor: Page;  // the visitor's booking page
  let uid = "";       // the call's id, in the portal and in Google

  async function newPage(size: "desktop" | "phone" = "desktop", theme = "dark", state?: unknown): Promise<Page> {
    const context = await browser.newContext({
      viewport: size === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: theme, timezoneId: "America/New_York", storageState: state,
    });
    await context.addCookies([{ name: "theme", value: theme, url: APP }]);
    // Cloudflare's "are you a person?" widget, always happy.
    await context.route("https://challenges.cloudflare.com/**", (route: { fulfill: (r: object) => void }) => route.fulfill({
      contentType: "text/javascript",
      body: `window.turnstile={render(el,o){const i=document.createElement("input");i.type="hidden";i.name="cf-turnstile-response";i.value="XXXX.DUMMY.TOKEN.XXXX";el.append(i);setTimeout(o.callback);return "1"},reset(){},remove(){}}`,
    }));
    // Google's own "Allow access?" screen: says yes at once.
    await context.route("https://accounts.google.com/**", (route: { request: () => { url: () => string }; fulfill: (r: object) => void }) => {
      const q = new URL(route.request().url()).searchParams;
      route.fulfill({ status: 302, headers: { Location: `${q.get("redirect_uri")}?code=yes&state=${q.get("state")}` } });
    });
    return context.newPage();
  }
  const shot = async (page: Page, name: string) => { await page.waitForTimeout(1200); await page.screenshot({ path: join(SHOTS, `calendar-${name}.png`) }); };
  const startInGoogle = () => Date.parse(google.get(uid)!.start.dateTime);
  const startInPortal = async () => Date.parse((await db.query("select starts_at from public.bookings where cal_booking_uid = $1", [uid])).rows[0].starts_at.toISOString());
  const beads = (page: Page) => page.locator("button.bead");

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    server = pretendGoogle();
    await new Promise<void>((resolve) => server.listen(8790, "127.0.0.1", resolve));
    auth = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    const { data, error } = await auth.auth.admin.createUser({ email: adminEmail, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    await acceptTerms(auth, data.user.id);
    adminId = data.user.id;
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'admin', $2, 'Alex Admin')", [adminId, adminEmail]);
    // Start with no open hours, like a new calendar.
    await db.query("update public.settings set value = jsonb_set(value, '{hours}', '{}') where key = 'booking_calendar'");
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await db?.query("delete from public.organizations where id in (select org_id from public.bookings where attendee_email = $1)", [guestEmail]).catch(() => {});
    await db?.query("delete from public.bookings where attendee_email = $1", [guestEmail]).catch(() => {});
    await db?.query("delete from auth.users where email = $1", [guestEmail]).catch(() => {});
    await db?.query("update public.settings set value = jsonb_set(value, '{hours}', '{}') where key = 'booking_calendar'").catch(() => {});
    await db?.query("delete from public.staff_members where user_id = $1", [adminId]).catch(() => {});
    await auth?.auth.admin.deleteUser(adminId).catch(() => {});
    await db?.end();
    server?.close();
  });

  it("an admin connects Google Calendar and paints the open hours", async () => {
    team = await newPage();
    await team.goto(`${APP}/sign-in`);
    await team.getByLabel("Email").fill(adminEmail);
    await team.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await team.getByRole("button", { name: "Sign in", exact: true }).click();
    await team.waitForURL("**/team/setup-2fa");
    await team.getByTestId("totp-secret").waitFor();
    await team.getByLabel("6-digit code").fill(totp((await team.getByTestId("totp-secret").getAttribute("data-secret"))!));
    await team.getByRole("button", { name: "Turn on two-factor" }).click();
    await team.waitForURL("**/account/recovery-codes**");
    await team.getByRole("button", { name: "I've saved my codes" }).click();
    await team.waitForURL(`${APP}/team`);

    await team.goto(`${APP}/team/calendar`);
    await team.getByRole("link", { name: "Connect Google Calendar" }).click();
    await team.getByText("Google Calendar connected", { exact: true }).waitFor();

    // Paint 10 to 12 on every weekday, a week from now (days before the
    // notice time or holidays would not count).
    await team.getByRole("button", { name: "Later week" }).click();
    await team.waitForURL("**week=**");
    await team.getByRole("button", { name: "Open hours" }).click();
    const cells = team.locator(".c").filter({ has: team.locator(".cell") });
    for (let i = 0; i < await cells.count(); i++) {
      const box = async (row: number) => (await cells.nth(i).locator(".cell").nth(row).boundingBox())!;
      const [from, to] = [await box(4), await box(7)]; // 10:00 and 11:30
      await team.mouse.move(from.x + 20, from.y + 10);
      await team.mouse.down();
      await team.mouse.move(to.x + 20, to.y + 10, { steps: 3 });
      await team.mouse.up();
    }
    await team.getByText("Saved", { exact: true }).waitFor();
    const painted = Object.fromEntries((await cells.evaluateAll((all: HTMLElement[]) => all.map((c) => c.dataset.day!)))
      .map((day: string) => [String(new Date(`${day}T00:00:00Z`).getUTCDay()), [[600, 720]]]));
    await expect.poll(async () => (await db.query("select value->'hours' as hours from public.settings where key = 'booking_calendar'")).rows[0].hours, { timeout: 10_000 }).toEqual(painted);
    await shot(team, "open-hours-dark");
  }, 90_000);

  it("a visitor books a time, and it lands in Google Calendar", async () => {
    visitor = await newPage();
    await visitor.goto(`${APP}/book`);
    await beads(visitor).first().waitFor();
    await shot(visitor, "book");
    await beads(visitor).first().click();
    await visitor.getByLabel("Your name").fill("Dana Whitfield");
    await visitor.getByLabel("Email for the invitation").fill(guestEmail);
    await shot(visitor, "book-form");
    await visitor.getByRole("button", { name: "Book this time" }).click();
    await visitor.getByText("You’re all set, Dana").waitFor();
    await shot(visitor, "all-set");
    uid = new URL(visitor.url()).pathname.split("/")[2];
    expect(google.get(uid)?.attendees).toEqual([{ email: guestEmail, displayName: "Dana Whitfield" }]);
    // Booking makes a lead but no portal account, so no portal invite email goes out either.
    expect((await db.query("select 1 from auth.users where email = $1", [guestEmail])).rowCount).toBe(0);
    expect(startInGoogle()).toBe(await startInPortal());
    expect(await visitor.getByRole("link", { name: "Join the video call" }).getAttribute("href")).toContain("meet.google.com");
  }, 60_000);

  it("the visitor changes the time, busy times are not offered, and Google follows", async () => {
    const before = startInGoogle();
    // Something of the team's own, right after the call: that time must go.
    google.set("dentist", { id: "dentist", status: "confirmed", summary: "Dentist", start: { dateTime: new Date(before + HOUR / 2).toISOString() }, end: { dateTime: new Date(before + HOUR).toISOString() } });
    await visitor.reload(); // their own link still works
    await visitor.getByRole("button", { name: "Change time" }).click();
    await visitor.getByText("Pick your new time").waitFor();
    const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
    const day = new Date(before).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
    expect(await visitor.getByRole("button", { name: `${day} at ${clock(before + HOUR / 2)}` }).count()).toBe(0);
    await visitor.getByRole("button", { name: `${day} at ${clock(before + HOUR)}` }).click();
    await visitor.getByRole("button", { name: "Move my call" }).click();
    await visitor.getByText("You’re all set, Dana").waitFor();
    expect(startInGoogle()).toBe(before + HOUR);
    expect(await startInPortal()).toBe(before + HOUR);
  }, 60_000);

  it("the team drags the call to another time, and Google follows", async () => {
    const before = startInGoogle();
    const day = new Date(before).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    await team.goto(`${APP}/team/calendar?week=${day}`);
    const call = team.locator("[data-call]");
    await call.click();
    await team.getByRole("heading", { name: "Dana Whitfield" }).waitFor();
    await shot(team, "week-dark");
    const state = await team.context().storageState();
    for (const [size, theme] of [["desktop", "light"], ["phone", "dark"], ["phone", "light"]] as const) {
      const other = await newPage(size, theme, state);
      await other.goto(`${APP}/team/calendar?week=${day}`);
      await other.locator(".cal-grid").waitFor();
      // Nothing may stick out sideways.
      expect(await other.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await shot(other, `week-${size}-${theme}`);
      await other.context().close();
    }
    const box = (await call.boundingBox())!;
    const hour = await team.locator(".hours span").evaluateAll((s: Element[]) => s[1].getBoundingClientRect().top - s[0].getBoundingClientRect().top);
    await team.mouse.move(box.x + 30, box.y + 10);
    await team.mouse.down();
    await team.mouse.move(box.x + 30, box.y + 10 + hour * 3, { steps: 10 }); // three hours later, outside the open hours: the team may
    await team.mouse.up();
    await team.getByText(/^Moved to/).waitFor();
    expect(startInGoogle()).toBe(before + 3 * HOUR);
    expect(await startInPortal()).toBe(before + 3 * HOUR);
  }, 90_000);

  it("a call moved inside Google Calendar moves in the portal too", async () => {
    const event = google.get(uid)!;
    for (const end of [event.start, event.end]) end.dateTime = new Date(Date.parse(end.dateTime) + HOUR).toISOString();
    await team.reload();
    await team.locator("[data-call]").waitFor();
    expect(await startInPortal()).toBe(startInGoogle());
  }, 60_000);

  it("the booking made a lead, and the team's invitation opens the portal with the plan and the call", async () => {
    const lead = (await db.query("select o.id, o.name, o.status, (select count(*)::int from public.org_members m where m.org_id = o.id) as people from public.bookings b join public.organizations o on o.id = b.org_id where b.cal_booking_uid = $1", [uid])).rows[0];
    expect(lead).toMatchObject({ name: "Dana Whitfield", status: "lead", people: 0 });
    // The website chat this call came from, with the plan it showed.
    const plan = { items: [
      { offer: "ai_fibers", name: "AI Fibers", does: ["Turns finished jobs into invoices the same day", "Follows up on quotes nobody has answered", "Asks happy customers for a review"] },
    ], verify: [] };
    const chat = (await db.query("insert into public.intake_sessions (email, status, transcript) values ($1, 'finished', $2) returning id", [guestEmail,
      JSON.stringify([{ role: "user", text: "Invoices eat my evenings", at: new Date().toISOString() }, { role: "assistant", text: "Your plan is below.", at: new Date().toISOString(), plan }])])).rows[0].id;
    await db.query("update public.bookings set intake_session_id = $1 where cal_booking_uid = $2", [chat, uid]);

    await team.goto(`${APP}/team/leads`);
    await team.getByText("Dana Whitfield").first().waitFor();
    const day = new Date(startInGoogle()).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    await team.goto(`${APP}/team/calendar?week=${day}`);
    await team.locator("[data-call]").click();
    await team.getByText("Not invited yet.").waitFor();
    await shot(team, "invite-before");
    await team.getByRole("button", { name: "Send portal invite" }).click();
    await team.getByText(/^Invited /).waitFor();
    await team.getByRole("button", { name: "Send the invite again" }).waitFor();
    await shot(team, "invite-after");
    const state = await team.context().storageState();
    for (const size of ["desktop", "phone"] as const) {
      const page = await newPage(size, "dark", state);
      await page.goto(`${APP}/team/leads/${lead.id}`);
      await page.getByRole("heading", { name: "Portal access" }).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await shot(page, `lead-${size}`);
      await page.context().close();
    }

    // The visitor opens the invitation, sets a password and is at home.
    const guest = await newPage();
    // (Emails name the portal's usual address; the test runs it on APP.)
    const link = new URL(((await latestEmailHtml(guestEmail)).match(/href="([^"]+)"/)?.[1] ?? "").replaceAll("&amp;", "&"));
    await guest.goto(`${APP}${link.pathname}${link.search}`);
    await guest.waitForURL("**/set-password**");
    // A new client has to accept the Terms first; then home opens.
    await guest.goto(`${APP}/home`);
    await guest.waitForURL("**/account/accept-terms**");
    await guest.getByRole("checkbox").check();
    await guest.getByRole("button", { name: "Continue" }).click();
    await guest.waitForURL("**/home**");
    await guest.getByRole("heading", { name: "Your plan" }).waitFor();
    await guest.getByText("Turns finished jobs into invoices the same day").waitFor();
    await guest.getByRole("link", { name: "Change or cancel" }).waitFor();
    await shot(guest, "home-desktop");
    const phone = await newPage("phone", "dark", await guest.context().storageState());
    await phone.goto(`${APP}/home`);
    await phone.getByRole("heading", { name: "Your plan" }).waitFor();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await shot(phone, "home-phone");

    // One company, with the person as its Owner and the chat linked.
    expect((await db.query("select m.role from public.org_members m where m.org_id = $1", [lead.id])).rows).toEqual([{ role: "owner" }]);
    expect((await db.query("select org_id from public.intake_sessions where id = $1", [chat])).rows[0].org_id).toBe(lead.id);
    await team.reload();
    await team.locator("[data-call]").click();
    await team.getByText("They have access to the portal.").waitFor();
  }, 90_000);

  it("the visitor cancels: gone from Google, and the page says so", async () => {
    await visitor.goto(`${APP}/book/${uid}`);
    await visitor.getByRole("button", { name: "Cancel call" }).click();
    await visitor.getByRole("button", { name: "Yes, cancel my call" }).click();
    await visitor.getByText("Your call is cancelled.").waitFor();
    expect(google.get(uid)?.status).toBe("cancelled");
    await visitor.goto(`${APP}/book/${uid}`);
    await visitor.getByText("This call is no longer booked").waitFor();
    const phone = await newPage("phone");
    await phone.goto(`${APP}/book`);
    await beads(phone).first().waitFor();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await shot(phone, "book-phone");
  }, 60_000);
});
