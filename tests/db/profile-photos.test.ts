// Database tests for profile pages and photos
// (migration 20261228210000_profile_photos.sql):
//   * the team (after two-factor) and clients change their own name and
//     photo; nobody changes anyone else's, and nobody's role changes;
//   * not signed-out visitors, temporary chat accounts, or a superadmin who
//     is viewing as a client;
//   * a client sees the photos of their own company and of the team members
//     they deal with, and never another client's;
//   * only a real JPEG is accepted.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_profile_photos");
const as = h.as;
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const save = (q: Query, name: string, photo: string | null = null, remove = false) =>
  q("select public.save_my_profile($1, $2, $3)", [name, photo, remove]);

// Whose photos come back, by the short names in U ("ownerA", "manager1" ...).
const names = Object.fromEntries(Object.entries(U).map(([name, id]) => [id, name]));
const visible = async (q: Query) =>
  (await q("select user_id from public.profile_photos")).map((r) => names[r.user_id as string]).sort();
// Gives every sample account a photo.
const EVERYONE = `insert into public.profile_photos (user_id, photo) select id, '${PHOTO}' from auth.users;`;

const THREAD = "d0000000-0000-4000-8000-0000000000d1";
// A message from manager2 (not assigned to client A) in client A's thread.
const wrote = (note: boolean) => `${EVERYONE}
  insert into public.threads (id, org_id, subject, created_by) values ('${THREAD}', '${ORG.A}', 'Hello', '${U.ownerA}');
  insert into public.messages (thread_id, org_id, kind, author_id, body, is_internal_note)
    values ('${THREAD}', '${ORG.A}', 'staff', '${U.manager2}', 'Hi', ${note});`;

const VIEW = "e0000000-0000-4000-8000-0000000000e1";
const viewingA = `insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason, expires_at)
  values ('${VIEW}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking a page for the client', now() + interval '10 minutes');`;

describe.skipIf(!ADMIN_URL)("profile photos: saving", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("a manager changes their own name, and only the name", async () => {
    await as("manager1", "aal2", async (q) => {
      const before = await q("select user_id, role, email, full_name from public.staff_members order by user_id");
      await save(q, "  New Name ");
      const after = await q("select user_id, role, email, full_name from public.staff_members order by user_id");
      expect(after).toEqual(before.map((r) => (r.user_id === U.manager1 ? { ...r, full_name: "New Name" } : r)));
    });
  });

  it("a client changes their own name, seen by a colleague, and stays a client", async () => {
    await as("memberA", "aal1", async (q) => {
      await save(q, "Casey Client", PHOTO);
      expect(await q("select display_name from public.profiles where user_id = $1", [U.memberA])).toEqual([{ display_name: "Casey Client" }]);
      expect(await visible(q)).toEqual(["memberA"]);
      expect(await q("select role from public.org_members where user_id = $1", [U.memberA])).toEqual([{ role: "member" }]);
      expect(await q("select user_id from public.staff_members where user_id = $1", [U.memberA])).toEqual([]);
    });
  });

  it("saves, replaces and removes a photo", async () => {
    await as("ownerA", "aal1", async (q) => {
      await save(q, "Owner", PHOTO);
      await save(q, "Owner", PHOTO.replace("4AAQ", "5BBR"));
      expect((await q("select photo from public.profile_photos"))[0].photo).toContain("5BBR");
      // Saving only a name leaves the photo alone.
      await save(q, "Owner Two");
      expect(await visible(q)).toEqual(["ownerA"]);
      await save(q, "Owner Two", null, true);
      expect(await visible(q)).toEqual([]);
    });
  });

  it("refuses the team before two-factor, chat visitors and signed-out visitors", async () => {
    expect(await as("manager1", "aal1", (q) => fails(save(q, "Someone")))).toMatch(/Not allowed/);
    expect(await as("anon", "aal1", (q) => fails(save(q, "Someone")))).toMatch(/permission denied/);
    // A website visitor who only has the chat's temporary account.
    const visitor = await as("lead", "aal1", async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)",
        [JSON.stringify({ sub: U.lead, aal: "aal1", role: "authenticated", is_anonymous: true })]);
      return fails(save(q, "Someone"));
    });
    expect(visitor).toMatch(/Not allowed/);
  });

  it("refuses a superadmin who is viewing as a client", async () => {
    expect(await as("super1", "aal2", (q) => fails(save(q, "Someone")), viewingA, { "x-view-as": VIEW })).toMatch(/Not allowed/);
  });

  it("refuses an empty or endless name, and anything that is not a JPEG", async () => {
    const tries: [string, string | null, RegExp][] = [
      ["   ", null, /1 to 120/], ["x".repeat(121), null, /1 to 120/],
      ["Ok", "data:image/svg+xml;base64,PHN2Zz4=", /check constraint/],
      ["Ok", "data:image/jpeg;base64,PHN2Zz4=", /check constraint/],
      ["Ok", `data:image/jpeg;base64,/9j/${"A".repeat(90_000)}`, /check constraint/],
    ];
    for (const [name, photo, why] of tries) {
      expect(await as("ownerA", "aal1", (q) => fails(save(q, name, photo)))).toMatch(why);
    }
  });

  it("nobody writes the photo table directly", async () => {
    for (const [who, aal] of [["manager1", "aal2"], ["ownerA", "aal1"]] as const) {
      const insert = `insert into public.profile_photos (user_id, photo) values ('${U[who]}', '${PHOTO}')`;
      expect(await as(who, aal, (q) => fails(q(insert)))).toMatch(/permission denied/);
      expect(await as(who, aal, (q) => fails(q("delete from public.profile_photos")), EVERYONE)).toMatch(/permission denied/);
    }
  });
});

describe.skipIf(!ADMIN_URL)("profile photos: who sees whose", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("a client sees their own company and their assigned manager, never another client", async () => {
    for (const who of ["ownerA", "memberA"] as const) {
      expect(await as(who, "aal1", visible, EVERYONE), who).toEqual(["manager1", "memberA", "ownerA"]);
    }
    expect(await as("ownerB", "aal1", visible, EVERYONE)).toEqual(["ownerB"]);
    expect(await as("lead", "aal1", visible, EVERYONE)).toEqual(["lead"]);
  });

  it("a team member who wrote to the client is seen by that client only", async () => {
    expect(await as("ownerA", "aal1", visible, wrote(false))).toEqual(["manager1", "manager2", "memberA", "ownerA"]);
    expect(await as("ownerB", "aal1", visible, wrote(false))).toEqual(["ownerB"]);
  });

  it("a team-only note does not give its writer away", async () => {
    expect(await as("ownerA", "aal1", visible, wrote(true))).not.toContain("manager2");
  });

  it("people who left are no longer shown to clients", async () => {
    const left = `${EVERYONE}
      update public.staff_members set active = false where user_id = '${U.manager1}';
      update public.org_members set status = 'removed' where user_id = '${U.memberA}';`;
    expect(await as("ownerA", "aal1", visible, left)).toEqual(["ownerA"]);
    // And someone who left the company sees only themselves.
    expect(await as("memberA", "aal1", visible, left)).toEqual(["memberA"]);
  });

  it("the team sees everyone after two-factor, and nobody before", async () => {
    expect(await as("manager2", "aal2", visible, EVERYONE)).toEqual(Object.keys(U).sort());
    expect(await as("manager2", "aal1", visible, EVERYONE)).toEqual([]);
    expect(await as("anon", "aal1", (q) => fails(visible(q)), EVERYONE)).toMatch(/permission denied/);
  });

  it("a superadmin viewing as a client sees what that client sees, plus themselves", async () => {
    expect(await as("super1", "aal2", visible, EVERYONE + viewingA, { "x-view-as": VIEW }))
      .toEqual(["manager1", "memberA", "ownerA", "super1"]);
  });
});
