// End-to-end proof of the client Approvals and Messages screens, in a real
// browser (Chromium via Playwright), against a full local Supabase (with its
// data API) and the running portal.
//
// What it proves:
//   * the approval inbox lists the waiting item; the item shows version 2,
//     and version 1 is one click away in the version history;
//   * a Member whose approvals.decide right was taken away sees the item
//     read-only, and the database refuses their decision too;
//   * the Owner pins a comment to the text, then approves with a note: the
//     decision row is stored (person, version, note) and the item is approved;
//   * the Owner's thread list marks the new thread unread; the thread never
//     shows the staff-only internal note; a reply posts and the thread is
//     then marked read.
// Screenshots (phone and desktop, dark and light) go to .shots/.
//
// Skipped unless E2E_SUPABASE_URL is set. How to run: see the top of
// tests/e2e/auth-flow.test.ts (same setup).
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
type Page = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

describe.skipIf(!SUPABASE_URL)("client approvals and messages, end to end in a browser", () => {
  const run = Date.now();
  // Unique emails, so this file never collides with the other browser tests.
  const ownerEmail = `e2e-approvals-owner-${run}@example.test`;
  const memberEmail = `e2e-approvals-member-${run}@example.test`;
  const ids = { owner: "", member: "", org: "", item: "", v1: "", v2: "", thread: "" };
  const NOTE_TEXT = `Staff only note ${run}: check the invoice before replying`;
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let browser: Browser;

  async function newPage(theme: "dark" | "light" = "dark", size: keyof typeof VIEWPORTS = "desktop"): Promise<Page> {
    const context = await browser.newContext({ viewport: VIEWPORTS[size], deviceScaleFactor: 1, colorScheme: theme });
    if (theme === "light") await context.addCookies([{ name: "theme", value: "light", url: APP }]);
    return context.newPage();
  }
  async function signIn(page: Page, email: string) {
    await page.goto(`${APP}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${APP}/home`);
  }
  const shot = (page: Page, name: string) => savePicture(page, { path: join(SHOTS, `${name}.png`), fullPage: true });

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    for (const [key, email] of [["owner", ownerEmail], ["member", memberEmail]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      await acceptTerms(admin, data.user.id);
      ids[key] = data.user.id;
    }

    // The client's data, written straight into the database as its owner.
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
    ids.org = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`E2E Approvals ${run}`]);
    await db.query(
      `insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'member')`,
      [ids.org, ids.owner, ids.member],
    );
    await db.query("insert into public.profiles (user_id, display_name) values ($1, 'Dana Owner')", [ids.owner]);
    // The Member loses the right to decide (a personal "deny").
    await db.query(
      `insert into public.permission_overrides (user_id, org_id, permission_key, effect) values ($1, $2, 'approvals.decide', 'deny')`,
      [ids.member, ids.org],
    );
    // An approval item with two versions, waiting on version 2, and a team comment on version 1.
    ids.item = await one(
      `insert into public.approval_items (org_id, title, type, status, current_version, due_date)
       values ($1, 'Lead reply email', 'copy', 'waiting', 2, current_date + 2) returning id`, [ids.org]);
    ids.v1 = await one(
      `insert into public.approval_versions (org_id, item_id, version, content, created_at)
       values ($1, $2, 1, 'Hi there, thanks for reaching out. You can also call the office line.', now() - interval '2 days') returning id`,
      [ids.org, ids.item]);
    ids.v2 = await one(
      `insert into public.approval_versions (org_id, item_id, version, content, change_note)
       values ($1, $2, 2, $3, 'Shorter opening. Added service areas.') returning id`,
      [ids.org, ids.item, "Hi there,\n\nThanks for asking. We clean homes and offices across Tampa.\n\nHere are two times that work for a free walkthrough. Reply with the one you prefer.\n\nTalk soon,\nThe Brightside team"]);
    await db.query(
      `insert into public.approval_comments (org_id, item_id, version_id, author_id, body) values ($1, $2, $3, null, 'Should we mention the service areas?')`,
      [ids.org, ids.item, ids.v1]);
    // A thread: the client asked, the team answered, and a staff-only note came last.
    ids.thread = await one("insert into public.threads (org_id, subject, created_by) values ($1, 'Starter build', $2) returning id", [ids.org, ids.owner]);
    await db.query(
      `insert into public.messages (org_id, thread_id, author_id, kind, body, is_internal_note, created_at) values
         ($1, $2, $3, 'client', 'When will the review bot go live?', false, now() - interval '3 hours'),
         ($1, $2, null, 'staff', 'It is waiting on your approval of the lead reply email.', false, now() - interval '2 hours'),
         ($1, $2, null, 'staff', $4, true, now() - interval '1 hour')`,
      [ids.org, ids.thread, ids.owner, NOTE_TEXT]);

    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup. Versions and decisions are "never edited", so
    // removing the organization needs the retention switch, like the
    // retention job uses. The organization goes first, so deleting the users
    // does not try to edit a stored decision.
    if (ids.org) {
      await db?.query("begin");
      await db?.query("set local app.retention_delete = 'on'");
      await db?.query("delete from public.organizations where id = $1", [ids.org]).catch(() => {});
      await db?.query("commit").catch(() => {});
    }
    for (const id of [ids.owner, ids.member]) if (id) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("shows the inbox and the waiting item (screenshots: phone and desktop, dark and light)", async () => {
    for (const theme of ["dark", "light"] as const) {
      for (const size of ["desktop", "phone"] as const) {
        const page = await newPage(theme, size);
        await signIn(page, ownerEmail);

        await page.goto(`${APP}/approvals`);
        await page.getByRole("link", { name: /Lead reply email/ }).first().waitFor();
        await shot(page, `approvals-${size}-${theme}`);

        await page.goto(`${APP}/approvals/${ids.item}`);
        await page.getByRole("heading", { name: "Lead reply email" }).waitFor();
        await expect(page.getByTestId("item-status").textContent()).resolves.toBe("Waiting on you");
        await page.getByRole("button", { name: "Approve version 2" }).waitFor();
        await shot(page, `approval-item-${size}-${theme}`);
        await page.context().close();
      }
    }
  }, 120_000);

  it("keeps older versions one click away", async () => {
    const page = await newPage();
    await signIn(page, ownerEmail);
    await page.goto(`${APP}/approvals/${ids.item}`);
    await page.getByRole("link", { name: /^v1/ }).click();
    await page.waitForURL(`**/approvals/${ids.item}?v=1`);
    await page.getByText(/call the office line/).waitFor();
    await page.getByText("You're looking at version 1. The current version is 2, and decisions apply to it.").waitFor();
    await page.context().close();
  }, 60_000);

  it("a Member without the decide right sees the item read-only, and the database refuses them too", async () => {
    const page = await newPage();
    await signIn(page, memberEmail);
    await page.goto(`${APP}/approvals/${ids.item}`);
    await page.getByTestId("decide-read-only").waitFor();
    expect(await page.getByRole("button", { name: "Approve version 2" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Request changes" }).count()).toBe(0);
    await shot(page, "approval-item-read-only-desktop-dark");
    await page.context().close();

    // Straight to the database through the data API, as the Member.
    const member = createClient(SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    const { error: signInError } = await member.auth.signInWithPassword({ email: memberEmail, password: PASSWORD });
    expect(signInError).toBeNull();
    const { error } = await member.rpc("decide_approval", { p_item: ids.item, p_decision: "approved" });
    expect(error?.message).toMatch(/Not allowed/);
    const { rows } = await db.query("select count(*)::int as n from public.approval_decisions where item_id = $1", [ids.item]);
    expect(rows[0].n).toBe(0);
  }, 60_000);

  it("the Owner pins a comment to the text", async () => {
    const page = await newPage();
    await signIn(page, ownerEmail);
    await page.goto(`${APP}/approvals/${ids.item}`);
    // Select the version's text, as a person would with the mouse.
    const text = page.getByTestId("version-text");
    await text.selectText();
    await text.dispatchEvent("mouseup");
    const form = page.getByTestId("pinned-comment");
    await form.getByPlaceholder("What should change here?").fill("Can we offer three times?");
    await form.getByRole("button", { name: "Post comment" }).click();
    await page.getByTestId("comment").filter({ hasText: "Can we offer three times?" }).waitFor();

    const { rows } = await db.query(
      "select author_id, version_id, anchor->>'type' as type from public.approval_comments where body = 'Can we offer three times?'");
    expect(rows).toEqual([{ author_id: ids.owner, version_id: ids.v2, type: "text" }]);
    await page.context().close();
  }, 60_000);

  it("the Owner approves with a note: the decision is stored and the item is approved", async () => {
    const page = await newPage();
    await signIn(page, ownerEmail);
    await page.goto(`${APP}/approvals/${ids.item}`);
    await page.getByLabel("Note for the team (optional)").fill("Looks great, ship it");
    await page.getByRole("button", { name: "Approve version 2" }).click();
    await page.getByTestId("decision-summary").waitFor();
    await expect(page.getByTestId("item-status").textContent()).resolves.toBe("Approved");
    await shot(page, "approval-item-approved-desktop-dark");

    const decision = await db.query(
      "select decision, note, decided_by, version_id, user_agent is not null as device from public.approval_decisions where item_id = $1",
      [ids.item]);
    expect(decision.rows).toEqual([
      { decision: "approved", note: "Looks great, ship it", decided_by: ids.owner, version_id: ids.v2, device: true },
    ]);
    const item = await db.query("select status from public.approval_items where id = $1", [ids.item]);
    expect(item.rows[0].status).toBe("approved");

    // The inbox now lists it under "Decided".
    await page.goto(`${APP}/approvals`);
    await page.getByText("Nothing is waiting for you right now.").waitFor();
    await page.context().close();
  }, 60_000);

  it("messages: unread marker, no internal note, a reply posts (screenshots: phone and desktop, dark and light)", async () => {
    const page = await newPage();
    await signIn(page, ownerEmail);
    await page.goto(`${APP}/messages`);
    const row = page.getByTestId("thread-row").filter({ hasText: "Starter build" });
    await row.waitFor();
    expect(await row.getAttribute("data-unread")).toBe("true");
    // The preview is the team's answer, not the newer internal note.
    await expect(row.textContent()).resolves.toContain("It is waiting on your approval");
    expect(await page.getByText(NOTE_TEXT).count()).toBe(0);

    await row.click();
    await page.waitForURL(`**/messages/${ids.thread}`);
    await page.getByText("When will the review bot go live?").waitFor();
    await page.getByText("It is waiting on your approval of the lead reply email.").first().waitFor();
    expect(await page.getByText(NOTE_TEXT).count()).toBe(0);
    expect(await page.content()).not.toContain(NOTE_TEXT);

    await page.getByLabel("Write a message").fill("Thanks, approved it just now.");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByTestId("message").filter({ hasText: "Thanks, approved it just now." }).waitFor();
    const sent = await db.query(
      "select kind, author_id, is_internal_note from public.messages where thread_id = $1 and body = 'Thanks, approved it just now.'",
      [ids.thread]);
    expect(sent.rows).toEqual([{ kind: "client", author_id: ids.owner, is_internal_note: false }]);

    // Opening the thread and replying marked it read.
    const read = await db.query("select count(*)::int as n from public.thread_reads where thread_id = $1 and user_id = $2", [ids.thread, ids.owner]);
    expect(read.rows[0].n).toBe(1);
    await page.goto(`${APP}/messages`);
    expect(await page.getByTestId("thread-row").filter({ hasText: "Starter build" }).getAttribute("data-unread")).toBe("false");
    await page.context().close();

    for (const theme of ["dark", "light"] as const) {
      for (const size of ["desktop", "phone"] as const) {
        const p = await newPage(theme, size);
        await signIn(p, ownerEmail);
        await p.goto(`${APP}/messages`);
        await p.getByTestId("thread-row").first().waitFor();
        await shot(p, `messages-${size}-${theme}`);
        await p.goto(`${APP}/messages/${ids.thread}`);
        await p.getByTestId("message").first().waitFor();
        await shot(p, `message-thread-${size}-${theme}`);
        await p.context().close();
      }
    }
  }, 120_000);
});
