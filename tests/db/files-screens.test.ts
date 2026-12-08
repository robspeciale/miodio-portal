// Database tests for the Files screen (migration 20261208001400): the
// bucket's upload limits, and public.file_download, the recorded step before
// every download link. They sign in as each sample account from the spec's
// "Tests that must pass" table. Harness and accounts: tests/db/harness.ts.
//
// The files table and the bucket's own rules (migration 20261208000400) are
// tested in tests/db/work.test.ts; this file adds the two steps the screen
// itself takes: writing the row after an upload, and the download.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type User } from "./harness";

const h = createHarness("portal_test_files_screens");
const as = h.as;

const FILE = { A: "f2000000-0000-4000-8000-00000000000a", B: "f2000000-0000-4000-8000-00000000000b" };
const SHA = "b".repeat(64);
type Aal = "aal1" | "aal2";

// What file_download answers for this person: the file's name, or null.
const download = (user: User, aal: Aal, file: string, headers?: Record<string, string>) =>
  as(user, aal, async (q) => ((await q("select * from public.file_download($1)", [file]))[0]?.name as string | undefined) ?? null,
    undefined, headers);

// How many download entries the audit log holds for a file (read as the owner).
const downloadsLogged = async (file: string) =>
  (await h.db.query("select count(*)::int as n from public.audit_log where action = 'files.download' and target_id = $1", [file])).rows[0].n as number;

// Same as download(), but keeps what the function wrote (no rollback), so
// the audit entry can be counted afterwards.
async function downloadAndKeep(user: User, aal: Aal, file: string) {
  return as(user, aal, async (q) => {
    const name = ((await q("select * from public.file_download($1)", [file]))[0]?.name as string | undefined) ?? null;
    await q("reset role");
    await q("commit");
    await q("begin");
    return name;
  });
}

describe.skipIf(!ADMIN_URL)("files screen: upload limits and recorded downloads", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into public.files (id, org_id, name, size_bytes, mime_type, sha256, uploaded_by, storage_path) values
        ('${FILE.A}', '${ORG.A}', 'Brand notes.pdf', 412000, 'application/pdf', '${SHA}', '${U.ownerA}', '${ORG.A}/${FILE.A}/Brand_notes.pdf'),
        ('${FILE.B}', '${ORG.B}', 'B plan.pdf', 1000, 'application/pdf', '${SHA}', '${U.ownerB}', '${ORG.B}/${FILE.B}/B_plan.pdf');
    `);
  });
  afterAll(() => h.teardown());

  it("the bucket refuses files over 50 MB and types not on the list", async () => {
    const { rows } = await h.db.query("select file_size_limit, allowed_mime_types from storage.buckets where id = 'org-files'");
    expect(Number(rows[0].file_size_limit)).toBe(50 * 1024 * 1024);
    expect(rows[0].allowed_mime_types).toContain("application/pdf");
    expect(rows[0].allowed_mime_types).not.toContain("image/svg+xml");
    expect(rows[0].allowed_mime_types).not.toContain("text/html");
  });

  describe("file_download: who gets client A's file (the spec's role table)", () => {
    const cases: [User, Aal, boolean][] = [
      ["ownerA", "aal1", true],
      ["memberA", "aal1", true],
      ["ownerB", "aal1", false],
      ["lead", "aal1", false],
      ["manager1", "aal2", true],   // assigned to A
      ["manager1", "aal1", false],  // staff need two-factor
      ["manager2", "aal2", false],  // assigned to nobody
      ["admin", "aal2", true],
      ["admin", "aal1", false],
      ["super1", "aal2", true],
      ["super1", "aal1", false],
    ];
    for (const [user, aal, allowed] of cases) {
      it(`${user} (${aal}) ${allowed ? "gets it" : "gets nothing"}`, async () => {
        expect(await download(user, aal, FILE.A)).toBe(allowed ? "Brand notes.pdf" : null);
      });
    }

    it("a made-up id gets nothing, the same answer as a file you may not read", async () => {
      expect(await download("ownerA", "aal1", "f2000000-0000-4000-8000-000000000999")).toBeNull();
      expect(await download("ownerA", "aal1", FILE.B)).toBeNull();
    });

    it("signed-out visitors and the server key cannot call it at all", async () => {
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.file_download($1)", [FILE.A]))))
        .toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q("select * from public.file_download($1)", [FILE.A]))))
        .toMatch(/permission denied/);
    });
  });

  it("each allowed download writes one audit entry with the person; a refused one writes none", async () => {
    const before = await downloadsLogged(FILE.A);
    expect(await downloadAndKeep("memberA", "aal1", FILE.A)).toBe("Brand notes.pdf");
    expect(await downloadAndKeep("ownerB", "aal1", FILE.A)).toBeNull();
    expect(await downloadsLogged(FILE.A)).toBe(before + 1);
    const { rows } = await h.db.query(
      "select actor_id, actor_role, org_id, details from public.audit_log where action = 'files.download' and target_id = $1 order by id desc limit 1",
      [FILE.A]);
    expect(rows[0]).toMatchObject({ actor_id: U.memberA, actor_role: "member", org_id: ORG.A, details: { size_bytes: 412000 } });
  });

  it("view as client: the superadmin can download client A's file (reading is allowed), but not client B's", async () => {
    const session = await as("super1", "aal2", async (q) => {
      const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking the files screen"]))[0].id as string;
      await q("reset role");
      await q("commit");
      await q("begin");
      return sid;
    });
    const headers = { "x-view-as": session };
    expect(await download("super1", "aal2", FILE.A, headers)).toBe("Brand notes.pdf");
    expect(await download("super1", "aal2", FILE.B, headers)).toBeNull();
  });

  describe("recording an upload (the screen's second step, as the person)", () => {
    const row = (org: string, path: string) =>
      `insert into public.files (org_id, name, size_bytes, mime_type, sha256, storage_path)
       values ('${org}', 'New.pdf', 10, 'application/pdf', '${SHA}', '${path}') returning uploaded_by`;
    const newPath = (org: string) => `${org}/f2000000-0000-4000-8000-000000000123/New.pdf`;

    it("Owner and Member of A record a file for A, always under their own name", async () => {
      for (const user of ["ownerA", "memberA"] as const) {
        expect(await as(user, "aal1", async (q) => (await q(row(ORG.A, newPath(ORG.A))))[0].uploaded_by)).toBe(U[user]);
      }
    });

    it("nobody records a file for a company they cannot upload to, or under another company's folder", async () => {
      expect(await as("ownerB", "aal1", (q) => fails(q(row(ORG.A, newPath(ORG.A)))))).toMatch(/row-level security/);
      expect(await as("lead", "aal1", (q) => fails(q(row(ORG.A, newPath(ORG.A)))))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(q(row(ORG.A, newPath(ORG.B)))))).toMatch(/check constraint/);
      expect(await as("manager2", "aal2", (q) => fails(q(row(ORG.A, newPath(ORG.A)))))).toMatch(/row-level security/);
      expect(await as("manager1", "aal1", (q) => fails(q(row(ORG.A, newPath(ORG.A)))))).toMatch(/row-level security/);
    });

    it("the same storage path can be recorded only once", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(row(ORG.A, `${ORG.A}/${FILE.A}/Brand_notes.pdf`))))).toMatch(/duplicate key/);
    });
  });
});
