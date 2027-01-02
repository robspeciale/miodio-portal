// End-to-end proof of the client Files and vault screen (/files), in a real
// browser (Chromium via Playwright), against a full local Supabase (with its
// data API and Storage) and the running portal.
//
// What it proves:
//   * the Owner uploads a small PDF from the screen: the bytes go straight to
//     the private bucket, the row is recorded with the right size and
//     fingerprint, and the file is listed under its project;
//   * the download link answers with a 60-second signed link, and fetching
//     it returns exactly the uploaded bytes; the download is in the audit log;
//   * the Owner of ANOTHER company gets "not found" from the same link, and
//     the database and Storage refuse them directly too;
//   * the Owner adds a saved login: it is listed with a masked username and
//     the secret appears nowhere on the page; Replace stores a new sealed
//     version, which opens with the server's private key to the new value;
//   * after a team member's reveal (made through the database function, as
//     the team member, with a fresh code), the Owner sees who opened it and
//     when, plus a view-as visit, in the access log; a Member does not;
//   * the Owner deletes the file: row and bytes are gone.
// Screenshots (phone and desktop, dark and light) go to .shots/.
//
// Needs the vault keys: CI makes a fresh test-only pair each run
// (.github/workflows/ci.yml). Skipped unless E2E_SUPABASE_URL is set. How to
// run: see the top of tests/e2e/auth-flow.test.ts (same setup), plus
// VAULT_PUBLIC_KEY and VAULT_SECRET_KEY in .env.local
// (node --experimental-strip-types scripts/vault-keygen.ts).
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { open } from "../../src/lib/crypto/seal";
import { savePicture } from "./picture";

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

// A tiny but real PDF.
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n" +
  "trailer<</Root 1 0 R>>\n%%EOF\n",
);
const PDF_NAME = "Brand voice notes.pdf";

describe.skipIf(!SUPABASE_URL)("client files and vault, end to end in a browser", () => {
  const run = Date.now();
  // Unique emails, so this file never collides with the other browser tests.
  const emails = {
    owner: `e2e-files-owner-${run}@example.test`,
    member: `e2e-files-member-${run}@example.test`,
    otherOwner: `e2e-files-other-${run}@example.test`,
    manager: `e2e-files-manager-${run}@example.test`,
  };
  const ids = { owner: "", member: "", otherOwner: "", manager: "", org: "", otherOrg: "", project: "", file: "", item: "" };
  const SECRET_1 = `First-secret-${run}`;
  const SECRET_2 = `Second-secret-${run}`;
  const USERNAME = "robert@brightside.test";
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
  // Waits until a database query returns a row (a server action finished).
  async function waitForRow(sql: string, params: unknown[]) {
    for (let i = 0; i < 60; i++) {
      const { rows } = await db.query(sql, params);
      if (rows.length) return rows[0];
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`No row for: ${sql}`);
  }

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright");
    mkdirSync(SHOTS, { recursive: true });
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    for (const key of ["owner", "member", "otherOwner", "manager"] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email: emails[key], password: PASSWORD, email_confirm: true });
      if (error) throw error;
      ids[key] = data.user.id;
    }

    // Two client companies and a team member assigned to the first.
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
    ids.org = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`E2E Files ${run}`]);
    ids.otherOrg = await one("insert into public.organizations (name, status) values ($1, 'client') returning id", [`E2E Other ${run}`]);
    await db.query(
      `insert into public.org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'member'), ($4, $5, 'owner')`,
      [ids.org, ids.owner, ids.member, ids.otherOrg, ids.otherOwner]);
    await db.query("insert into public.profiles (user_id, display_name) values ($1, 'Dana Owner')", [ids.owner]);
    await db.query("insert into public.staff_members (user_id, role, email, full_name) values ($1, 'manager', $2, 'E2E Manager')",
      [ids.manager, emails.manager]);
    await db.query("insert into public.org_assignments (org_id, staff_user_id) values ($1, $2)", [ids.org, ids.manager]);
    ids.project = await one("insert into public.projects (org_id, name, status) values ($1, 'Starter build', 'in_progress') returning id", [ids.org]);

    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    // Best-effort cleanup. Stored bytes go first (Supabase refuses to delete
    // a user who still owns a stored file). The access log and view-as
    // records are "never edited", so they go with the retention switch, like
    // the retention job.
    if (ids.org) {
      const { rows } = await db.query("select name from storage.objects where bucket_id = 'org-files' and name like $1", [`${ids.org}/%`]).catch(() => ({ rows: [] as { name: string }[] }));
      if (rows.length) await admin.storage.from("org-files").remove(rows.map((r: { name: string }) => r.name)).catch(() => {});
      await db?.query("begin");
      await db?.query("set local app.retention_delete = 'on'");
      await db?.query("delete from public.vault_access_log where org_id = $1", [ids.org]).catch(() => {});
      await db?.query("delete from public.impersonation_sessions where org_id = $1", [ids.org]).catch(() => {});
      await db?.query("delete from public.organizations where id = any($1)", [[ids.org, ids.otherOrg]]).catch(() => {});
      await db?.query("commit").catch(() => {});
    }
    await db?.query("delete from public.staff_members where user_id = $1", [ids.manager]).catch(() => {});
    for (const key of ["owner", "member", "otherOwner", "manager"] as const) {
      if (ids[key]) await admin?.auth.admin.deleteUser(ids[key]).catch(() => {});
    }
    await db?.end();
  });

  it("the Owner uploads a PDF: bytes in the private bucket, row recorded, listed under its project", async () => {
    const page = await newPage();
    await signIn(page, emails.owner);
    await page.goto(`${APP}/files`);
    await page.getByRole("heading", { name: "Share files and logins safely" }).waitFor();

    await page.getByLabel("Add to project").selectOption(ids.project);
    await page.locator("#file-upload").setInputFiles({ name: PDF_NAME, mimeType: "application/pdf", buffer: PDF });
    await page.getByText(`${PDF_NAME} is uploaded.`).waitFor({ timeout: 30_000 });
    await page.getByTestId("file-row").filter({ hasText: PDF_NAME }).waitFor();

    const row = await waitForRow(
      "select id, project_id, size_bytes, mime_type, sha256, uploaded_by, storage_path from public.files where org_id = $1 and name = $2",
      [ids.org, PDF_NAME]);
    ids.file = row.id;
    expect(row).toMatchObject({
      project_id: ids.project, mime_type: "application/pdf", uploaded_by: ids.owner,
      sha256: createHash("sha256").update(PDF).digest("hex"),
    });
    expect(Number(row.size_bytes)).toBe(PDF.length);
    expect(row.storage_path.startsWith(`${ids.org}/`)).toBe(true);
    // The bytes are in the private bucket at that path.
    const objects = await db.query("select 1 from storage.objects where bucket_id = 'org-files' and name = $1", [row.storage_path]);
    expect(objects.rowCount).toBe(1);

    // A file of a type that is not allowed is refused before anything is sent.
    await page.locator("#file-upload").setInputFiles({ name: "page.html", mimeType: "text/html", buffer: Buffer.from("<p>x</p>") });
    await page.getByText(/page\.html wasn't uploaded/).waitFor();
    await page.context().close();
  }, 90_000);

  it("download: a 60-second signed link that returns exactly the uploaded bytes, and it is audited", async () => {
    const page = await newPage();
    await signIn(page, emails.owner);
    // Our route answers with a redirect to a signed Storage link.
    const first = await page.request.get(`${APP}/files/${ids.file}/download`, { maxRedirects: 0 });
    expect(first.status()).toBe(303);
    const location = first.headers().location as string;
    expect(location).toContain("/storage/v1/object/sign/org-files/");
    expect(location).toContain("token=");
    // The signed link itself returns the bytes.
    const bytes = Buffer.from(await (await fetch(location)).arrayBuffer());
    expect(bytes.equals(PDF)).toBe(true);
    // Following the link the normal way gives the same bytes.
    const followed = await page.request.get(`${APP}/files/${ids.file}/download`);
    expect(Buffer.from(await followed.body()).equals(PDF)).toBe(true);

    const audit = await db.query(
      "select actor_id from public.audit_log where action = 'files.download' and target_id = $1", [ids.file]);
    expect(audit.rows.length).toBeGreaterThanOrEqual(2);
    expect(audit.rows[0].actor_id).toBe(ids.owner);
    await page.context().close();
  }, 60_000);

  it("a client of another company cannot get the file, through the portal or directly", async () => {
    const page = await newPage();
    await signIn(page, emails.otherOwner);
    const res = await page.request.get(`${APP}/files/${ids.file}/download`, { maxRedirects: 0 });
    expect(res.status()).toBe(404);
    await page.goto(`${APP}/files`);
    await page.getByRole("heading", { name: "Share files and logins safely" }).waitFor();
    expect(await page.getByText(PDF_NAME).count()).toBe(0);
    await page.context().close();

    // Straight to the database and Storage, as that person.
    const other = createClient(SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    const { error: signInError } = await other.auth.signInWithPassword({ email: emails.otherOwner, password: PASSWORD });
    expect(signInError).toBeNull();
    const { rows } = await db.query("select storage_path from public.files where id = $1", [ids.file]);
    const path = rows[0].storage_path as string;
    const { data: seen } = await other.from("files").select("id").eq("id", ids.file);
    expect(seen).toEqual([]);
    const { data: link } = await other.storage.from("org-files").createSignedUrl(path, 60);
    expect(link?.signedUrl ?? null).toBeNull();
    const { data: blob } = await other.storage.from("org-files").download(path);
    expect(blob).toBeNull();
    const { data: rpc } = await other.rpc("file_download", { p_file: ids.file });
    expect(rpc).toEqual([]);
    // Nor can they upload into the first company's folder.
    const { error: uploadError } = await other.storage.from("org-files")
      .upload(`${ids.org}/${crypto.randomUUID()}/x.pdf`, PDF, { contentType: "application/pdf" });
    expect(uploadError).not.toBeNull();
  }, 60_000);

  it("the Owner adds a saved login (masked) and replaces it; the secret never shows", async () => {
    const page = await newPage();
    await signIn(page, emails.owner);
    await page.goto(`${APP}/files`);

    await page.getByRole("button", { name: "Add a login" }).first().click();
    const add = page.getByRole("dialog", { name: "Add a login" });
    await add.getByLabel("System name").fill("Office inbox");
    // The login belongs to one project, so it is deleted 30 days after that project ends.
    await add.getByLabel("Which project is it for?").selectOption(ids.project);
    await add.getByLabel("Username or email (optional)").fill(USERNAME);
    await add.getByLabel("Password or key").fill(SECRET_1);
    await add.getByRole("button", { name: "Save login" }).click();

    const item = page.getByTestId("vault-item").filter({ hasText: "Office inbox" });
    await item.waitFor();
    await expect(item.getByTestId("vault-hint").textContent()).resolves.toBe("Login · ro***@brightside.test");
    let html = await page.content();
    expect(html).not.toContain(SECRET_1);
    expect(html).not.toContain(USERNAME);

    const saved = await waitForRow("select id, username_hint, project_id from public.vault_items where org_id = $1 and system_name = 'Office inbox'", [ids.org]);
    ids.item = saved.id;
    expect(saved.username_hint).toBe("ro***@brightside.test");
    expect(saved.project_id).toBe(ids.project);

    // Replace: a new sealed version.
    await item.getByRole("button", { name: "Replace", exact: true }).click();
    const replace = page.getByRole("dialog", { name: "Replace Office inbox" });
    await replace.getByLabel("Username or email (optional)").fill(USERNAME);
    await replace.getByLabel("Password or key").fill(SECRET_2);
    await replace.getByRole("button", { name: "Replace login" }).click();
    await waitForRow("select 1 from public.vault_access_log where item_id = $1 and action = 'replace'", [ids.item]);
    html = await page.content();
    expect(html).not.toContain(SECRET_2);

    // The database holds only sealed bytes: two versions, neither readable.
    const secrets = await db.query(
      "select version, position(convert_to($2, 'UTF8') in ciphertext) > 0 as plain from private.vault_secrets where item_id = $1 order by version",
      [ids.item, SECRET_2]);
    expect(secrets.rows).toEqual([{ version: 1, plain: false }, { version: 2, plain: false }]);
    const log = await db.query("select action, actor_id from public.vault_access_log where item_id = $1 order by id", [ids.item]);
    expect(log.rows).toEqual([{ action: "add", actor_id: ids.owner }, { action: "replace", actor_id: ids.owner }]);
    await page.context().close();
  }, 90_000);

  it("after a team member's reveal, the Owner sees who opened it and when; a Member does not", async () => {
    // The team member's reveal, made through the database function as that
    // person, with an authenticator code entered just now (the "amr" list).
    const now = Math.floor(Date.now() / 1000);
    await db.query("begin");
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      sub: ids.manager, role: "authenticated", aal: "aal2", email: emails.manager,
      amr: [{ method: "password", timestamp: now - 60 }, { method: "totp", timestamp: now - 5 }],
    })]);
    const revealed = (await db.query("select public.vault_reveal($1, $2) as r", [ids.item, "Connecting the inbox to the reply bot"])).rows[0].r;
    await db.query("commit");
    // What came back is sealed; the server's private key opens it to the
    // replaced value (the key pair CI made for this run).
    if (process.env.VAULT_SECRET_KEY) {
      const plain = JSON.parse(open(revealed.sealed, process.env.VAULT_SECRET_KEY, `miodio-vault/org:${ids.org}/item:${ids.item}`));
      expect(plain).toEqual({ u: USERNAME, s: SECRET_2 });
    }
    // A superadmin's earlier "view as" visit to this company.
    await db.query(
      `insert into public.impersonation_sessions (superadmin_name, org_id, reason, started_at, expires_at, ended_at)
       values ('E2E Superadmin', $1, 'Checking the files screen', now() - interval '1 hour', now() - interval '30 minutes', now() - interval '50 minutes')`,
      [ids.org]);

    const page = await newPage();
    await signIn(page, emails.owner);
    await page.goto(`${APP}/files`);
    const opened = page.getByTestId("vault-item").filter({ hasText: "Office inbox" }).getByTestId("vault-opened");
    await expect(opened.textContent()).resolves.toMatch(/E2E Manager opened .+ · “Connecting the inbox to the reply bot”/);
    const log = page.getByTestId("access-log");
    await log.getByText("E2E Manager opened Office inbox").waitFor();
    await log.getByText("E2E Superadmin viewed your portal as you").waitFor();
    await page.context().close();

    // A Member sees the login but not the log, and cannot delete it.
    const member = await newPage();
    await signIn(member, emails.member);
    await member.goto(`${APP}/files`);
    await member.getByTestId("vault-item").filter({ hasText: "Office inbox" }).waitFor();
    expect(await member.getByTestId("access-log").count()).toBe(0);
    expect(await member.getByTestId("vault-opened").count()).toBe(0);
    expect(await member.getByRole("button", { name: /Delete the saved login/ }).count()).toBe(0);
    await member.context().close();
  }, 90_000);

  it("screenshots: phone and desktop, dark and light", async () => {
    for (const theme of ["dark", "light"] as const) {
      for (const size of ["desktop", "phone"] as const) {
        const page = await newPage(theme, size);
        await signIn(page, emails.owner);
        await page.goto(`${APP}/files`);
        await page.getByTestId("file-row").first().waitFor();
        await page.getByTestId("vault-item").first().waitFor();
        await shot(page, `files-vault-${size}-${theme}`);
        await page.context().close();
      }
    }
  }, 120_000);

  it("the Owner deletes the file: the row and the bytes are gone", async () => {
    const { rows } = await db.query("select storage_path from public.files where id = $1", [ids.file]);
    const path = rows[0].storage_path as string;
    const page = await newPage();
    await signIn(page, emails.owner);
    await page.goto(`${APP}/files`);
    const row = page.getByTestId("file-row").filter({ hasText: PDF_NAME });
    await row.getByRole("button", { name: `Delete ${PDF_NAME}` }).click();
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("No files yet.", { exact: false }).waitFor();

    expect((await db.query("select 1 from public.files where id = $1", [ids.file])).rowCount).toBe(0);
    for (let i = 0; i < 20; i++) {
      if ((await db.query("select 1 from storage.objects where name = $1", [path])).rowCount === 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect((await db.query("select 1 from storage.objects where name = $1", [path])).rowCount).toBe(0);
    await page.context().close();
  }, 60_000);
});
