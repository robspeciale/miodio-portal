// Database security tests for two-factor recovery codes
// (migration 20261208001800). They act as each sample account and check what
// the DATABASE itself allows: nobody reads a code fingerprint through the
// API, only the narrow functions work, a new set needs a fresh two-factor
// code, each code works once, and tries are limited.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_recovery");
const as = h.as;

// A well-formed stored value (the database only checks its shape).
const fakeHash = (n: number) =>
  `scrypt$16384$8$1$${String(n).padStart(22, "s")}$${String(n).padStart(43, "h")}`;
const tenHashes = (start: number) => Array.from({ length: 10 }, (_, i) => fakeHash(start + i));
const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// Ten codes for a user, arranged with full rights before a test runs.
const codesFor = (user: keyof typeof U, start: number) =>
  `insert into private.recovery_codes (id, user_id, code_hash) values ${
    tenHashes(start).map((hash, i) => `('${id(start + i)}', '${U[user]}', '${hash}')`).join(", ")};`;

// Sign-in token claims with the "amr" list Supabase writes when an
// authenticator code is entered, ageSeconds ago (null: no code this sign-in).
const withCode = (q: Query, user: keyof typeof U, aal: "aal1" | "aal2", ageSeconds: number | null) => {
  const now = Math.floor(Date.now() / 1000);
  const amr = [{ method: "password", timestamp: now - 3600 }];
  if (ageSeconds !== null) amr.push({ method: "totp", timestamp: now - ageSeconds });
  return q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U[user], aal, role: "authenticated", amr })]);
};
const issue = (hashes: string[]) => `select public.recovery_codes_issue(array[${hashes.map((x) => `'${x}'`).join(",")}]::text[])`;

const CLIENTS: (keyof typeof U)[] = ["ownerA", "memberA", "ownerB", "lead"];
const STAFF: (keyof typeof U)[] = ["manager1", "manager2", "admin", "super1"];
const EVERYONE: User[] = [...CLIENTS, ...STAFF, "anon", "server"];

describe.skipIf(!ADMIN_URL)("two-factor recovery codes", () => {
  beforeAll(async () => {
    await h.setup();
  });
  afterAll(async () => {
    await h.teardown();
  });

  describe("nobody reads the stored codes through the API", () => {
    it("no role can read or change either table directly, with or without two-factor", async () => {
      for (const user of EVERYONE) {
        for (const aal of ["aal1", "aal2"] as const) {
          for (const sql of [
            "select * from private.recovery_codes",
            "select * from private.recovery_code_attempts",
            `insert into private.recovery_codes (user_id, code_hash) values ('${U.ownerA}', '${fakeHash(1)}')`,
            "delete from private.recovery_codes",
          ]) {
            expect(await as(user, aal, (q) => fails(q(sql))), `${user} ${aal}: ${sql}`).toMatch(/permission denied/);
          }
        }
      }
    });

    it("signed-in people (clients, managers, admins, superadmins) cannot call the server-only functions", async () => {
      for (const user of [...CLIENTS, ...STAFF]) {
        for (const sql of [
          `select public.recovery_code_attempt('${U[user]}')`,
          `select * from public.recovery_code_unused('${U[user]}')`,
          `select public.recovery_code_redeem('${U[user]}', '${id(1)}')`,
        ]) {
          expect(await as(user, "aal2", (q) => fails(q(sql)), codesFor(user, 1)), `${user}: ${sql}`).toMatch(/permission denied/);
        }
      }
    });

    it("signed-out visitors can call nothing, and private helpers stay private", async () => {
      for (const sql of [
        issue(tenHashes(1)),
        "select * from public.recovery_codes_status()",
        `select public.recovery_code_attempt('${U.ownerA}')`,
        `select * from public.recovery_code_unused('${U.ownerA}')`,
        `select public.recovery_code_redeem('${U.ownerA}', '${id(1)}')`,
      ]) {
        expect(await as("anon", "aal1", (q) => fails(q(sql))), sql).toMatch(/permission denied/);
      }
      expect(await as("super1", "aal2", (q) => fails(q(
        `select private.recovery_audit('${U.ownerA}', 'fake', 'forged', '{}'::jsonb)`)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(
        `select private.recovery_audit('${U.ownerA}', 'fake', 'forged', '{}'::jsonb)`)))).toMatch(/permission denied/);
    });

    it("the status shows only counts, only for yourself", async () => {
      const setup = codesFor("ownerA", 1) + codesFor("ownerB", 20) +
        `update private.recovery_codes set used_at = now() where id = '${id(1)}';`;
      const mine = await as("ownerA", "aal1", (q) => q("select * from public.recovery_codes_status()"), setup);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ total: 10, remaining: 9 });
      expect(Object.keys(mine[0]).sort()).toEqual(["created_at", "remaining", "total"]);
      // Someone with no codes: zero, and no date.
      expect(await as("memberA", "aal1", (q) => q("select * from public.recovery_codes_status()"), setup))
        .toEqual([{ total: 0, remaining: 0, created_at: null }]);
      // The server key has no status function: it is for the signed-in person only.
      expect(await as("server", "aal1", (q) => fails(q("select * from public.recovery_codes_status()")))).toMatch(/permission denied/);
    });
  });

  describe("making a set needs a fresh two-factor code", () => {
    it("every sample person can make their own set right after entering a code", async () => {
      for (const user of [...CLIENTS, ...STAFF]) {
        const rows = await as(user, "aal2", async (q) => {
          await withCode(q, user, "aal2", 10);
          await q(issue(tenHashes(100)));
          await q("reset role");
          return q(`select user_id::text as u, used_at from private.recovery_codes where user_id = '${U[user]}'`);
        });
        expect(rows, user).toHaveLength(10);
        expect(rows.every((r) => r.u === U[user] && r.used_at === null), user).toBe(true);
      }
    });

    it("is refused below two-factor, with an old code, or with no code in this sign-in", async () => {
      for (const user of ["ownerA", "manager1", "admin", "super1"] as const) {
        for (const [aal, age] of [["aal1", 10], ["aal2", 301], ["aal2", null], ["aal1", null]] as const) {
          const error = await as(user, aal, async (q) => {
            await withCode(q, user, aal, age);
            return fails(q(issue(tenHashes(100))));
          });
          expect(error, `${user} ${aal} ${age}`).toMatch(/fresh two-factor code/);
        }
      }
    });

    it("takes exactly 10 different, well-formed fingerprints", async () => {
      const attempt = (hashes: string[]) => as("ownerA", "aal2", async (q) => {
        await withCode(q, "ownerA", "aal2", 10);
        return fails(q(issue(hashes)));
      });
      expect(await attempt(tenHashes(1).slice(0, 9))).toMatch(/Exactly 10/);
      expect(await attempt([...tenHashes(1).slice(0, 9), fakeHash(1)])).toMatch(/Exactly 10/);
      expect(await attempt([...tenHashes(1).slice(0, 9), "k7m2-x9qd"])).toMatch(/check constraint/); // a plain code
    });

    it("a new set replaces the old one and only touches your own codes; both are in the audit log, without fingerprints", async () => {
      const result = await as("ownerA", "aal2", async (q) => {
        await withCode(q, "ownerA", "aal2", 10);
        await q(issue(tenHashes(100)));
        await q(issue(tenHashes(200)));
        await q("reset role");
        return {
          mine: (await q(`select code_hash from private.recovery_codes where user_id = '${U.ownerA}' order by code_hash`)).map((r) => r.code_hash),
          others: (await q(`select count(*)::int as n from private.recovery_codes where user_id = '${U.memberA}'`))[0].n,
          audit: await q(`select action, actor_id::text as actor, actor_role, details::text as details from public.audit_log
                           where target_table = 'recovery_codes' order by id`),
        };
      }, codesFor("memberA", 1));
      expect(result.mine).toEqual(tenHashes(200).sort());
      expect(result.others).toBe(10);
      expect(result.audit.map((a) => a.action)).toEqual(["recovery_codes.issued", "recovery_codes.regenerated"]);
      // The actor is the person (a client role is named only for a company action).
      expect(result.audit.every((a) => a.actor === U.ownerA && a.actor_role === "user")).toBe(true);
      expect(result.audit.some((a) => String(a.details).includes("scrypt"))).toBe(false);
    });

    it("is refused while a superadmin is viewing as a client (read-only)", async () => {
      const session = await as("super1", "aal2", async (q) => {
        const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking a sign-in question for the client"]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return sid;
      });
      const error = await as("super1", "aal2", async (q) => {
        await withCode(q, "super1", "aal2", 10);
        return fails(q(issue(tenHashes(100))));
      }, undefined, { "x-view-as": session });
      expect(error).toMatch(/fresh two-factor code/);
    });
  });

  describe("using a code (server only)", () => {
    it("allows 5 tries per person per 15 minutes; other people are not affected", async () => {
      const answers = await as("server", "aal1", async (q) => {
        const out: boolean[] = [];
        for (let i = 0; i < 6; i++) out.push((await q(`select public.recovery_code_attempt('${U.manager1}') as ok`))[0].ok as boolean);
        out.push((await q(`select public.recovery_code_attempt('${U.ownerA}') as ok`))[0].ok as boolean);
        return out;
      });
      expect(answers).toEqual([true, true, true, true, true, false, true]);
      // Tries older than 15 minutes no longer count.
      const later = await as("server", "aal1", (q) => q(`select public.recovery_code_attempt('${U.manager1}') as ok`),
        `insert into private.recovery_code_attempts (user_id, at)
           select '${U.manager1}', now() - interval '16 minutes' from generate_series(1, 5);`);
      expect(later[0].ok).toBe(true);
    });

    it("lists only that person's unused fingerprints", async () => {
      const rows = await as("server", "aal1", (q) => q(`select id::text as id from public.recovery_code_unused('${U.ownerA}') order by id`),
        codesFor("ownerA", 1) + codesFor("ownerB", 20) + `update private.recovery_codes set used_at = now() where id = '${id(1)}';`);
      expect(rows.map((r) => r.id)).toEqual(tenHashes(2).slice(0, 9).map((_, i) => id(2 + i)));
    });

    it("each code works once, only for its owner, and each use is in the audit log", async () => {
      const result = await as("server", "aal1", async (q) => {
        const first = (await q(`select public.recovery_code_redeem('${U.manager1}', '${id(1)}') as n`))[0].n;
        const again = (await q(`select public.recovery_code_redeem('${U.manager1}', '${id(1)}') as n`))[0].n;
        const notTheirs = (await q(`select public.recovery_code_redeem('${U.manager2}', '${id(2)}') as n`))[0].n;
        await q("reset role");
        const audit = await q(`select action, actor_id::text as actor, actor_email, actor_role, details from public.audit_log
                                where action = 'recovery_codes.used'`);
        return { first, again, notTheirs, audit };
      }, codesFor("manager1", 1));
      expect(result).toMatchObject({ first: 9, again: -1, notTheirs: -1 });
      expect(result.audit).toEqual([{
        action: "recovery_codes.used", actor: U.manager1, actor_email: "manager1@example.test",
        actor_role: "manager", details: { remaining: 9 },
      }]);
    });
  });

  it("deleting a person deletes their codes and tries", async () => {
    const left = await as("server", "aal1", async (q) => {
      await q("reset role");
      await q(`delete from auth.users where id = '${U.memberA}'`);
      return q(`select (select count(*)::int from private.recovery_codes where user_id = '${U.memberA}') as codes,
                       (select count(*)::int from private.recovery_code_attempts where user_id = '${U.memberA}') as tries`);
    }, codesFor("memberA", 1) + `insert into private.recovery_code_attempts (user_id) values ('${U.memberA}');
      delete from public.org_members where user_id = '${U.memberA}';`);
    expect(left).toEqual([{ codes: 0, tries: 0 }]);
  });
});
