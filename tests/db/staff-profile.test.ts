// Database tests for the team's Profile page
// (migration 20261228210000_staff_profile.sql):
//   * every team member changes their own name and photo, after two-factor;
//   * nobody else can: not clients, not signed-out visitors, not a
//     superadmin who is viewing as a client;
//   * the function never touches the role, or anyone else's row;
//   * you read only your own photo, and only a real JPEG is accepted.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_staff_profile");
const as = h.as;
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const save = (q: Query, name: string, photo: string | null = null, remove = false) =>
  q("select public.save_my_profile($1, $2, $3)", [name, photo, remove]);
const photos = async (q: Query) => (await q("select user_id from public.staff_photos")).map((r) => r.user_id);

describe.skipIf(!ADMIN_URL)("staff profile", () => {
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

  it("saves, replaces and removes a photo that only its owner can read", async () => {
    await as("manager1", "aal2", async (q) => {
      await save(q, "Manager", PHOTO);
      await save(q, "Manager", PHOTO.replace("4AAQ", "5BBR"));
      expect((await q("select photo from public.staff_photos"))[0].photo).toContain("5BBR");
      // Saving only a name leaves the photo alone.
      await save(q, "Manager Two");
      expect(await photos(q)).toEqual([U.manager1]);
      await save(q, "Manager Two", null, true);
      expect(await photos(q)).toEqual([]);
    });
    const someone = `insert into public.staff_photos (user_id, photo) values ('${U.manager1}', '${PHOTO}')`;
    expect(await as("super1", "aal2", photos, someone)).toEqual([]);
    expect(await as("manager1", "aal1", photos, someone)).toEqual([]);
    expect(await as("ownerA", "aal1", photos, someone)).toEqual([]);
  });

  it("refuses everyone who is not on the team or has not passed two-factor", async () => {
    for (const [who, aal] of [["manager1", "aal1"], ["ownerA", "aal1"], ["lead", "aal2"]] as const) {
      expect(await as(who, aal, (q) => fails(save(q, "Someone"))), who).toMatch(/Not allowed/);
    }
    expect(await as("anon", "aal1", (q) => fails(save(q, "Someone")))).toMatch(/permission denied/);
  });

  it("refuses a superadmin who is viewing as a client", async () => {
    const id = "e0000000-0000-4000-8000-0000000000e1";
    const session = `insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason, expires_at)
      values ('${id}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking a page for the client', now() + interval '10 minutes')`;
    expect(await as("super1", "aal2", (q) => fails(save(q, "Someone")), session, { "x-view-as": id })).toMatch(/Not allowed/);
  });

  it("refuses an empty or endless name, and anything that is not a JPEG", async () => {
    const tries: [string, string | null, RegExp][] = [
      ["   ", null, /1 to 120/], ["x".repeat(121), null, /1 to 120/],
      ["Ok", "data:image/svg+xml;base64,PHN2Zz4=", /check constraint/],
      ["Ok", "data:image/jpeg;base64,PHN2Zz4=", /check constraint/],
      ["Ok", `data:image/jpeg;base64,/9j/${"A".repeat(90_000)}`, /check constraint/],
    ];
    for (const [name, photo, why] of tries) {
      expect(await as("manager1", "aal2", (q) => fails(save(q, name, photo)))).toMatch(why);
    }
  });

  it("nobody writes the photo table directly", async () => {
    const insert = `insert into public.staff_photos (user_id, photo) values ('${U.manager1}', '${PHOTO}')`;
    expect(await as("manager1", "aal2", (q) => fails(q(insert)))).toMatch(/permission denied/);
  });
});
