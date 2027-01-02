// End-to-end check of the installable phone app, in a real browser
// (Chromium via Playwright) against the full local Supabase.
//
// What it proves:
//   * the manifest, icons and service worker load, every page links the
//     manifest, and the security policy lets the worker run;
//   * the worker registers, saves only the offline page, and shows it when
//     the connection drops;
//   * "Turn on phone notifications" saves this device in push_subscriptions, it
//     shows as on after a reload, another account turning alerts on in the
//     same browser takes the device over, and "Turn off" removes the row;
//   * on an iPhone that has not added the app to the Home Screen, the short
//     "Add to Home Screen first" guide is shown instead.
//
// About the subscribe step: headless Chromium cannot reach a real push
// service (pushManager.subscribe fails with "push service not available"),
// so the browser's PushManager is replaced by a stand-in that returns a
// subscription the way a real browser does (an fcm.googleapis.com address
// and real device keys). Everything after that (the page, the server action,
// row-level security, the database) is the real thing. Sending is covered by
// tests/push-send.test.ts and tests/notify.test.ts.
//
// Skipped unless E2E_SUPABASE_URL is set; the subscribe tests also need
// NEXT_PUBLIC_VAPID_PUBLIC_KEY in the build (CI makes a throwaway pair with
// scripts/vapid-keygen.ts). How to run: see the top of tests/e2e/auth-flow.test.ts.
import { createECDH, randomBytes } from "node:crypto";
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
const HAS_VAPID = !!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

// Playwright is preinstalled on the machine, not a project dependency: loose stand-ins.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

// The device's subscription, as a browser would hand it over.
function fakeSubscription() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${randomBytes(8).toString("hex")}`,
    expirationTime: null,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
  };
}

// Runs inside the page before its own scripts: replaces subscribe and
// getSubscription with a stand-in that remembers the subscription in
// localStorage (so it survives a reload, like a real one). Headless Chromium
// also reports notifications as "denied" even when the test grants them, so
// the permission answer is replaced too (as if the person tapped Allow).
function installFakePush(sub: ReturnType<typeof fakeSubscription>) {
  Object.defineProperty(Notification, "permission", { get: () => "granted" });
  Notification.requestPermission = async () => "granted";
  const KEY = "e2e-fake-push";
  const make = () => {
    const saved = localStorage.getItem(KEY);
    if (!saved) return null;
    const { json, serverKey } = JSON.parse(saved);
    return {
      endpoint: json.endpoint,
      options: { userVisibleOnly: true, applicationServerKey: new Uint8Array(serverKey).buffer },
      toJSON: () => json,
      unsubscribe: async () => { localStorage.removeItem(KEY); return true; },
    };
  };
  PushManager.prototype.getSubscription = async function () { return make() as unknown as PushSubscription; };
  PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
    const serverKey = [...new Uint8Array(options!.applicationServerKey as ArrayBuffer)];
    localStorage.setItem(KEY, JSON.stringify({ json: sub, serverKey }));
    return make() as unknown as PushSubscription;
  };
}

describe.skipIf(!SUPABASE_URL)("installable app and phone alerts, end to end in a browser", () => {
  const run = Date.now();
  const emails = [`e2e-pwa-a-${run}@example.test`, `e2e-pwa-b-${run}@example.test`];
  const userIds: string[] = [];
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  async function signIn(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
  }
  const rows = async (endpoint: string) =>
    (await db.query("select user_id, p256dh, auth, user_agent from public.push_subscriptions where endpoint = $1", [endpoint])).rows;

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    for (const email of emails) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      userIds.push(data.user.id);
    }
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Removing the accounts removes their push addresses too.
    for (const id of userIds) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("serves the manifest, the icons and the worker, and lets the worker run", async () => {
    const manifest = await fetch(`${APP}/manifest.webmanifest`);
    expect(manifest.status).toBe(200);
    const m = await manifest.json();
    expect(m).toMatchObject({ start_url: "/home", display: "standalone", theme_color: "#040a1c" });
    for (const icon of [...m.icons.map((i: { src: string }) => i.src), "/icons/apple-touch-icon.png", "/icons/badge-96.png"]) {
      const res = await fetch(`${APP}${icon}`);
      expect(res.status, icon).toBe(200);
      expect(res.headers.get("content-type"), icon).toBe("image/png");
    }
    const sw = await fetch(`${APP}/sw.js`);
    expect(sw.status).toBe(200);
    expect(sw.headers.get("content-type")).toContain("javascript");

    const signIn = await fetch(`${APP}/sign-in`);
    expect(signIn.headers.get("content-security-policy")).toContain("worker-src 'self'");
    const html = await signIn.text();
    expect(html).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest"/);
    expect(html).toContain('href="/icons/apple-touch-icon.png"');
  });

  it("registers the worker, keeps only the offline page, and shows it with no connection", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`${APP}/sign-in`);
    const active = await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL);
    expect(active).toBe(`${APP}/sw.js`);
    // Wait until the worker controls the page, then look at what it stored.
    await page.reload();
    const stored: string[] = await page.evaluate(async () => {
      const names = await caches.keys();
      const paths: string[] = [];
      for (const name of names) for (const r of await (await caches.open(name)).keys()) paths.push(new URL(r.url).pathname);
      return paths;
    });
    expect(stored).toContain("/offline");
    expect(stored.every((p) => p === "/offline" || /^\/_next\/static\/.+\.css$/.test(p)), stored.join()).toBe(true);

    await context.setOffline(true);
    await page.goto(`${APP}/home`);
    await page.getByRole("heading", { name: "You're offline" }).waitFor();
    await savePicture(page, { path: join(SHOTS, "pwa-offline-phone.png") });
    await context.close();
  }, 60_000);

  it.skipIf(!HAS_VAPID)("turns phone alerts on and off for this device, one person per device", async () => {
    const sub = fakeSubscription();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(installFakePush, sub);
    const page = await context.newPage();

    // Person A turns alerts on.
    await signIn(page, emails[0]);
    await page.goto(`${APP}/account/notifications`);
    await page.getByRole("button", { name: "Turn on phone notifications" }).click();
    await page.getByText("Phone notifications are on for this device.").waitFor();
    // No Push switch is on yet, so the page says to pick some.
    await page.getByText("Now choose which notifications reach your phone").waitFor();
    expect(await rows(sub.endpoint)).toEqual([
      { user_id: userIds[0], p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: expect.stringContaining("Mozilla") },
    ]);
    await savePicture(page, { path: join(SHOTS, "pwa-alerts-on-phone.png"), fullPage: true });

    // Still on after a reload (the browser has it and the server has it).
    await page.reload();
    await page.getByText("Phone notifications are on for this device.").waitFor();

    // Person B signs in on the same browser: for them it is off until they
    // turn it on, and then A no longer gets alerts on this device.
    await context.clearCookies();
    await signIn(page, emails[1]);
    await page.goto(`${APP}/account/notifications`);
    await page.getByText("Phone notifications are off for this device.").waitFor();
    await page.getByRole("button", { name: "Turn on phone notifications" }).click();
    await page.getByText("Phone notifications are on for this device.").waitFor();
    expect((await rows(sub.endpoint)).map((r) => r.user_id)).toEqual([userIds[1]]);

    // Turning off removes the row.
    await page.getByRole("button", { name: "Turn off phone notifications" }).click();
    await page.getByText("Phone notifications are off for this device.").waitFor();
    expect(await rows(sub.endpoint)).toEqual([]);
    await context.close();
  }, 90_000);

  it("on an iPhone not yet added to the Home Screen, shows the Add to Home Screen guide", async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    });
    // Safari in a tab has no push at all: remove it, as there.
    await context.addInitScript(() => { delete (window as { PushManager?: unknown }).PushManager; });
    const page = await context.newPage();
    await signIn(page, emails[0]);
    await page.goto(`${APP}/account/notifications`);
    await page.getByText("Add to Home Screen first").waitFor();
    expect(await page.getByRole("button", { name: "Turn on phone notifications" }).count()).toBe(0);
    await savePicture(page, { path: join(SHOTS, "pwa-ios-guide.png"), fullPage: true });
    await context.close();
  }, 60_000);
});
