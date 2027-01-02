// End-to-end check of profile photos for clients and the team, in a real
// browser (Chromium via Playwright), against a full local Supabase and the
// running portal.
//
// What it proves:
//   * a client opens Profile from the round button, places a photo by
//     dragging and zooming, saves it, and it shows at the top of the page;
//     what was inside the circle is really what was saved;
//   * the arrow keys and two fingers work too;
//   * the client's and the manager's photos show beside their messages, on
//     both sides, and in the client's list of people;
//   * someone at another company, and someone signed out, cannot open them;
//   * nothing is wider than a phone's screen.
// It saves screenshots under .shots/.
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

// An authenticator-app code (RFC 6238 TOTP), as in tests/e2e/auth-flow.test.ts.
function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/[=\s]/g, "").toUpperCase()]
    .map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[19] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// Two pictures that are easy to check: 800 by 400 pixels, one colour on the
// left half and another on the right, with a simple drawn person in the middle.
const drawing = (left: string, right: string) => `<style>body{margin:0}</style>
  <svg width="800" height="400" xmlns="http://www.w3.org/2000/svg">
    <rect width="400" height="400" fill="${left}"/><rect x="400" width="400" height="400" fill="${right}"/>
    <circle cx="400" cy="170" r="70" fill="#f2c9a5"/><path d="M270 400a130 130 0 0 1 260 0z" fill="#1c2b4a"/>
    <path d="M330 165a70 70 0 0 1 140 0q-70-50-140 0z" fill="#3a2a20"/>
  </svg>`;

describe.skipIf(!SUPABASE_URL)("profile photos, end to end in a browser", () => {
  const run = Date.now();
  const people = {
    owner: { email: `e2e-photo-owner-${run}@example.test`, id: "" },
    colleague: { email: `e2e-photo-colleague-${run}@example.test`, id: "" },
    stranger: { email: `e2e-photo-stranger-${run}@example.test`, id: "" }, // another company
    manager: { email: `e2e-photo-manager-${run}@example.test`, id: "" },
  };
  type Who = keyof typeof people;
  const states = {} as Record<Who, unknown>; // each person's signed-in browser
  const ids = { org: "", other: "", thread: "" };
  let db: Client;
  let browser: Browser;
  let pictures: { client: Buffer; team: Buffer };
  const problems: string[] = []; // errors the pages wrote to the browser's console

  async function newPage(who: Who, { width = 1440, height = 900, theme = "dark", touch = false } = {}): Promise<Page> {
    const context: BrowserContext = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: 2, colorScheme: theme, storageState: states[who], hasTouch: touch,
    });
    await context.addCookies([{ name: "theme", value: theme, url: APP }]);
    const page = await context.newPage();
    page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") problems.push(m.text()); });
    page.on("pageerror", (e: Error) => problems.push(e.message));
    return page;
  }
  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `photo-${name}.png`) });
  const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  // Waits until a picture has really arrived (a broken one has no width).
  const loaded = (page: Page, where: string) => page.waitForFunction((css: string) => {
    const pictures = [...document.querySelectorAll<HTMLImageElement>(css)];
    return pictures.length > 0 && pictures.every((i) => i.complete && i.naturalWidth === 192);
  }, where);

  async function choose(page: Page, file: Buffer) {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: /Choose a photo|Change photo/ }).click(),
    ]);
    await chooser.setFiles({ name: "me.png", mimeType: "image/png", buffer: file });
    await page.getByTestId("photo-cropper").waitFor();
  }
  // The colour of one spot of the crop box or of a photo, both given as a
  // share of its size (0.5 = the middle).
  const colour = (page: Page, css: string, x: number, y: number) => page.evaluate(([c, px, py]: [string, number, number]) => {
    const el = document.querySelector(c) as HTMLCanvasElement | HTMLImageElement;
    const copy = document.createElement("canvas");
    copy.width = copy.height = 100;
    const pen = copy.getContext("2d")!;
    pen.drawImage(el, 0, 0, 100, 100);
    const [r, g, b] = pen.getImageData(px * 100, py * 100, 1, 1).data;
    return r > g + 40 && r > b + 40 ? "red" : g > r + 40 && g > b ? "green" : b > r + 40 ? "blue" : `${r},${g},${b}`;
  }, [css, x, y]);
  const BOX = "[data-testid=photo-cropper] canvas";

  async function signIn(who: Who) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(people[who].email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    if (who === "manager") {
      // Team accounts must set up an authenticator app.
      await page.waitForURL("**/team/setup-2fa");
      const secret = page.getByTestId("totp-secret");
      await secret.waitFor();
      await page.getByLabel("6-digit code").fill(totp((await secret.getAttribute("data-secret"))!));
      await page.getByRole("button", { name: "Turn on two-factor" }).click();
      await page.waitForURL("**/account/recovery-codes**");
      await page.getByRole("button", { name: "I've saved my codes" }).click();
      await page.waitForURL(`${APP}/team`);
    } else {
      await page.waitForURL("**/home");
    }
    states[who] = await context.storageState();
    await context.close();
  }

  beforeAll(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    mkdirSync(SHOTS, { recursive: true });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    const admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    for (const p of Object.values(people)) {
      const { data, error } = await admin.auth.admin.createUser({ email: p.email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      p.id = data.user.id;
    }
    const add = async (sql: string, values: unknown[]) => (await db.query(sql, values)).rows[0]?.id as string;
    ids.org = await add("insert into public.organizations (name, status) values ($1, 'client') returning id", [`Harbor Bakery ${run}`]);
    ids.other = await add("insert into public.organizations (name, status) values ($1, 'client') returning id", [`Other Company ${run}`]);
    for (const [who, org, role] of [["owner", ids.org, "owner"], ["colleague", ids.org, "member"], ["stranger", ids.other, "owner"]] as const) {
      await db.query("insert into public.org_members (org_id, user_id, role) values ($1, $2, $3) on conflict do nothing", [org, people[who].id, role]);
    }
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'Morgan Reed')", [people.manager.id, people.manager.email]);
    await db.query("insert into public.org_assignments (org_id, staff_user_id) values ($1, $2)", [ids.org, people.manager.id]);
    ids.thread = await add("insert into public.threads (org_id, subject, created_by) values ($1, 'Holiday menu page', $2) returning id", [ids.org, people.owner.id]);
    const messages: [string, Who, string, boolean][] = [
      ["client", "owner", "Hi! Could we add the holiday menu to the home page this week?", false],
      ["staff", "manager", "Happy to. Send me the PDF and it will be up by Thursday.", false],
      ["staff", "manager", "Ask about their new opening hours too.", true],
      ["client", "colleague", "I just uploaded it to Files.", false],
    ];
    for (const [i, [kind, who, body, note]] of messages.entries()) {
      await db.query(`insert into public.messages (thread_id, org_id, kind, author_id, body, is_internal_note, created_at)
        values ($1, $2, $3, $4, $5, $6, now() - make_interval(mins => $7))`, [ids.thread, ids.org, kind, people[who].id, body, note, 30 - i]);
    }

    browser = await chromium.launch();
    const page = await (await browser.newContext({ viewport: { width: 800, height: 400 } })).newPage();
    const draw = async (left: string, right: string) => { await page.setContent(drawing(left, right)); return page.screenshot() as Promise<Buffer>; };
    pictures = { client: await draw("#d8442f", "#2f9e5b"), team: await draw("#2f55d8", "#2f55d8") };
    await page.context().close();
    for (const who of Object.keys(people) as Who[]) await signIn(who);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    // The team row goes; the sign-in stays switched off (the audit log names it).
    if (people.manager.id) await db.query("update public.staff_members set active = false where user_id = $1", [people.manager.id]).catch(() => {});
    await db?.end();
  });

  it("a client places, saves and sees their own photo", async () => {
    const page = await newPage("owner");
    await page.goto(`${APP}/home`);
    await page.locator("summary[aria-label]").last().click();
    await page.getByRole("link", { name: "Profile" }).click();
    await page.waitForURL("**/account/profile");
    await page.getByLabel("Name", { exact: true }).fill("Olive Hart");
    await choose(page, pictures.client);
    // It starts in the middle: red on the left of the circle, green on the right.
    expect(await colour(page, BOX, 0.1, 0.5)).toBe("red");
    expect(await colour(page, BOX, 0.9, 0.5)).toBe("green");
    // Drag the picture a long way to the right: only its left, red half is left.
    const box = await page.locator(BOX).boundingBox();
    await page.mouse.move(box.x + 60, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 60 + box.width, box.y + 60, { steps: 8 });
    await page.mouse.up();
    expect(await colour(page, BOX, 0.9, 0.1)).not.toBe("green");
    // The arrow keys move it back a little at a time.
    await page.locator(BOX).focus();
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
    expect(await colour(page, BOX, 0.9, 0.5)).toBe("green");
    await page.getByLabel("Zoom").fill("1.4");
    await shot(page, "crop");
    await page.getByRole("button", { name: "Use this photo" }).click();
    await page.getByText("Not saved yet").waitFor();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Your profile is saved.").waitFor();
    await loaded(page, "form img");
    await shot(page, "client-profile");
    // Cancelling a new picture leaves the saved photo alone.
    await choose(page, pictures.team);
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await colour(page, "form img", 0.1, 0.2)).toBe("red");

    // The photo and the name are at the top of the portal.
    await page.goto(`${APP}/home`);
    await loaded(page, "summary img");
    await page.locator("summary[aria-label]").last().click();
    await page.getByText("Olive Hart").waitFor();
    await shot(page, "client-menu");
    const saved = (await db.query("select length(photo) as n from public.profile_photos where user_id = $1", [people.owner.id])).rows[0];
    expect(saved.n).toBeLessThan(90_000);
    await page.context().close();
  }, 90_000);

  it("on a phone, two fingers zoom and one finger moves", async () => {
    const page = await newPage("colleague", { width: 390, height: 844, touch: true });
    await page.goto(`${APP}/account/profile`);
    await page.getByLabel("Name", { exact: true }).fill("Cam Diaz");
    await choose(page, pictures.client);
    expect(await fits(page)).toBe(true);
    const box = await page.locator(BOX).boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, points: number[][]) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([px, py], id) => ({ x: px, y: py, id })) });
    await touch("touchStart", [[x - 30, y], [x + 30, y]]);
    for (const d of [40, 50, 60]) await touch("touchMove", [[x - d, y], [x + d, y]]);
    await touch("touchEnd", []);
    const zoom = Number(await page.getByLabel("Zoom").inputValue());
    expect(zoom).toBeGreaterThan(1.7);
    expect(zoom).toBeLessThan(2.3);
    await touch("touchStart", [[x, y]]);
    for (const d of [20, 60, 120]) await touch("touchMove", [[x - d, y]]);
    await touch("touchEnd", []);
    expect(await colour(page, BOX, 0.2, 0.05)).not.toBe("red");
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
    await shot(page, "crop-phone");
    // Leaving without a photo: only the name is saved.
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Your profile is saved.").waitFor();
    await page.context().close();
  }, 60_000);

  it("photos show beside messages on both sides, and in the people list", async () => {
    // The manager adds a photo, then opens the conversation.
    const team = await newPage("manager");
    await team.goto(`${APP}/account/profile`);
    await choose(team, pictures.team);
    await team.getByRole("button", { name: "Use this photo" }).click();
    await team.getByRole("button", { name: "Save changes" }).click();
    await team.getByText("Your profile is saved.").waitFor();
    await team.goto(`${APP}/team/messages/${ids.thread}`);
    const beside = (page: Page, text: string) => page.locator("li").filter({ hasText: text }).last();
    await loaded(team, "main ol img[src^='/api/people/']");
    for (const text of ["holiday menu", "Happy to", "opening hours"]) {
      await beside(team, text).locator("img[src^='/api/people/']").waitFor();
    }
    await beside(team, "uploaded it").getByText("CD", { exact: true }).waitFor(); // no photo: initials
    await team.getByText("with this photo").waitFor();
    await shot(team, "team-thread");
    await team.goto(`${APP}/team/clients/${ids.org}`);
    await loaded(team, "main img[src^='/api/people/']");
    expect(await team.locator("main img[src^='/api/people/']").count()).toBe(2); // the manager and the owner
    const list = team.getByText("Olive Hart").first();
    await list.scrollIntoViewIfNeeded();
    await shot(team, "team-people");
    await team.context().close();

    // The client sees both photos, and still "The team", never a name.
    for (const [name, options] of [["", {}], ["-light", { theme: "light" }], ["-phone", { width: 390, height: 844 }]] as const) {
      const client = await newPage("owner", options);
      await client.goto(`${APP}/messages/${ids.thread}`);
      await loaded(client, "main ol img[src^='/api/people/']");
      await beside(client, "Happy to").locator("img[src^='/api/people/']").waitFor();
      await beside(client, "holiday menu").locator("img[src^='/api/people/']").waitFor();
      await beside(client, "Happy to").getByText("The team").waitFor();
      expect(await client.locator("main").first().innerText()).not.toMatch(/Morgan|opening hours/);
      expect(await fits(client)).toBe(true);
      await shot(client, `client-thread${name}`);
      await client.context().close();
    }
  }, 120_000);

  it("another company, and someone signed out, cannot open the photos", async () => {
    const status = async (who: Who, id: string) => {
      const page = await newPage(who);
      const answer = (await page.request.get(`${APP}/api/people/${id}/photo`)).status();
      await page.context().close();
      return answer;
    };
    expect(await status("colleague", people.owner.id)).toBe(200);
    expect(await status("colleague", people.manager.id)).toBe(200);
    expect(await status("stranger", people.owner.id)).toBe(404);
    expect(await status("stranger", people.manager.id)).toBe(404);
    expect(await status("owner", people.colleague.id)).toBe(404); // has no photo
    expect(await status("owner", "not-an-id")).toBe(404);
    expect((await fetch(`${APP}/api/people/${people.owner.id}/photo`, { redirect: "manual" })).status).not.toBe(200);
  }, 60_000);

  it("the browser reported no errors", () => {
    expect(problems).toEqual([]);
  });
});
