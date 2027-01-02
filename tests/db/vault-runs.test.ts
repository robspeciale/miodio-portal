// Database security tests for the vault (saved logins) and run logging
// (migration 20261208000800). They sign in as each sample account and check
// what the DATABASE itself lets them see and do. Harness and sample accounts:
// tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateMasterKeys, seal } from "../../src/lib/crypto/seal";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_vault_runs");
const as = h.as;

const id = (n: number) => `f1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ITEM = { A: id(1), B: id(2) };           // saved logins
const AUTO = { A: id(10), B: id(11), A_retired: id(12) }; // automations
const KEY_A = id(20);                           // automation A's reporting key id
const HASH_A = "a".repeat(64);

const keys = generateMasterKeys();
let fingerprint = "";
const ctx = (org: string, item: string) => `miodio-vault/org:${org}/item:${item}`;
const sealedFor = (org: string, item: string, secret = "hunter2") => JSON.stringify(seal(secret, keys.publicKey, ctx(org, item)));

type Aal = "aal1" | "aal2";
const count = async (p: Promise<Record<string, unknown>[]>) => (await p).length;

// The organizations whose rows this user can read in one table.
const orgsSeen = (user: User, aal: Aal, table: string) =>
  as(user, aal, async (q) => (await q(`select distinct org_id::text as o from ${table} order by 1`)).map((r) => r.o as string));

// Replaces the sign-in token's claims inside a test, to add the "amr" list
// Supabase writes when a code is entered. ageSeconds: how long ago.
const withCode = (q: Query, user: keyof typeof U, ageSeconds: number) =>
  q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
    sub: U[user], aal: "aal2", role: "authenticated",
    amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - 3600 },
          { method: "totp", timestamp: Math.floor(Date.now() / 1000) - ageSeconds }],
  })]);

const save = (item: string, org: string, name = "Stripe", sealed = sealedFor(org, item), key = fingerprint) =>
  `select public.vault_save('${item}', '${org}', '${name}', 'ro***', 'login', '${key}', '${sealed}'::jsonb) as action`;
const reveal = (item: string, reason = "Fixing the payment webhook") =>
  `select public.vault_reveal('${item}', '${reason}') as r`;

describe.skipIf(!ADMIN_URL)("vault and run logging", () => {
  beforeAll(async () => {
    await h.setup();
    fingerprint = (await h.db.query("select public.vault_register_key($1) as f", [keys.publicKey])).rows[0].f;
    const secret = (org: string, item: string) => {
      const s = JSON.parse(sealedFor(org, item));
      return `insert into private.vault_secrets (org_id, item_id, version, key_id, format, kem_ciphertext, wrapped_key, wrap_iv, iv, ciphertext)
        select '${org}', '${item}', 1, k.id, 1, decode('${s.kemCiphertext}', 'base64'), decode('${s.wrappedKey}', 'base64'),
               decode('${s.wrapIv}', 'base64'), decode('${s.iv}', 'base64'), decode('${s.ciphertext}', 'base64')
          from private.vault_keys k where k.fingerprint = '${fingerprint}';`;
    };
    await h.db.query(`
      insert into public.vault_items (id, org_id, system_name, username_hint, type, created_by) values
        ('${ITEM.A}', '${ORG.A}', 'Stripe', 'ro***', 'login', '${U.ownerA}'),
        ('${ITEM.B}', '${ORG.B}', 'Gmail', 'bo***', 'login', '${U.ownerB}');
      ${secret(ORG.A, ITEM.A)}
      ${secret(ORG.B, ITEM.B)}
      insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id, actor_name) values
        ('${ORG.A}', '${ITEM.A}', 'Stripe', 'add', '${U.ownerA}', 'Owner A'),
        ('${ORG.B}', '${ITEM.B}', 'Gmail', 'add', '${U.ownerB}', 'Owner B');
      insert into public.automations (id, org_id, name, status, minutes_per_task) values
        ('${AUTO.A}', '${ORG.A}', 'Invoice bot', 'active', 2.5),
        ('${AUTO.B}', '${ORG.B}', 'Lead bot', 'active', 1),
        ('${AUTO.A_retired}', '${ORG.A}', 'Old bot', 'retired', 1);
      insert into private.automation_keys (automation_id, org_id, key_id, token_hash) values
        ('${AUTO.A}', '${ORG.A}', '${KEY_A}', '${HASH_A}');
      insert into public.automation_runs (org_id, automation_id, external_id, result, tasks_done, minutes_saved, finished_at) values
        ('${ORG.A}', '${AUTO.A}', 'seed-1', 'success', 4, 10, now()),
        ('${ORG.B}', '${AUTO.B}', 'seed-1', 'failed', 0, 0, now());
    `);
  });

  afterAll(() => h.teardown());

  // ------------------------------------------------------------------
  // The spec's role table, for every new table.
  // ------------------------------------------------------------------
  describe("who sees which rows (the spec's role table)", () => {
    const all = [ORG.A, ORG.B].sort();
    // Expected organizations per sample role, per table.
    const table: Record<string, Partial<Record<string, string[]>>> = {
      // Read: Org
      "public.vault_items": { ownerA: [ORG.A], memberA: [ORG.A], ownerB: [ORG.B] },
      "public.automations": { ownerA: [ORG.A], memberA: [ORG.A], ownerB: [ORG.B] },
      // Read: vault.view_log (Owners, not Members)
      "public.vault_access_log": { ownerA: [ORG.A], memberA: [], ownerB: [ORG.B] },
      // Read: results.view (Owners and Members)
      "public.automation_runs": { ownerA: [ORG.A], memberA: [ORG.A], ownerB: [ORG.B] },
    };
    for (const [name, clients] of Object.entries(table)) {
      it(`${name}: each role sees exactly its own clients`, async () => {
        expect(await orgsSeen("ownerA", "aal1", name)).toEqual(clients.ownerA);
        expect(await orgsSeen("memberA", "aal1", name)).toEqual(clients.memberA);
        expect(await orgsSeen("ownerB", "aal1", name)).toEqual(clients.ownerB);
        expect(await orgsSeen("lead", "aal1", name)).toEqual([]);
        expect(await orgsSeen("manager1", "aal2", name)).toEqual([ORG.A]);
        expect(await orgsSeen("manager1", "aal1", name)).toEqual([]);
        expect(await orgsSeen("manager2", "aal2", name)).toEqual([]);
        expect(await orgsSeen("admin", "aal1", name)).toEqual([]);
        expect(await orgsSeen("super1", "aal1", name)).toEqual([]);
        expect(await orgsSeen("admin", "aal2", name)).toEqual(all);
        expect(await orgsSeen("super1", "aal2", name)).toEqual(all);
        expect(await as("anon", "aal1", (q) => fails(q(`select * from ${name}`)))).toMatch(/permission denied/);
      });
    }

    it("the sealed secrets, vault keys and automation keys are out of reach of every API role", async () => {
      for (const t of ["private.vault_secrets", "private.vault_keys", "private.automation_keys"]) {
        for (const user of ["super1", "ownerA", "anon", "server"] as User[]) {
          expect(await as(user, "aal2", (q) => fails(q(`select * from ${t}`)))).toMatch(/permission denied/);
        }
      }
    });

    it("nobody writes vault labels, the access log or runs directly", async () => {
      const attempts = [
        `insert into public.vault_items (org_id, system_name) values ('${ORG.A}', 'x')`,
        `update public.vault_items set system_name = 'x'`,
        `delete from public.vault_items`,
        `insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id) values ('${ORG.A}', '${ITEM.A}', 'x', 'add', '${U.ownerA}')`,
        `insert into public.automation_runs (org_id, automation_id, external_id, result, tasks_done, minutes_saved, finished_at)
           values ('${ORG.A}', '${AUTO.A}', 'x', 'success', 1, 1, now())`,
      ];
      for (const sql of attempts) {
        expect(await as("ownerA", "aal1", (q) => fails(q(sql)))).toMatch(/permission denied/);
        expect(await as("super1", "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
        expect(await as("server", "aal1", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
    });
  });

  // ------------------------------------------------------------------
  // Saving a login
  // ------------------------------------------------------------------
  describe("saving a login (vault.add)", () => {
    const NEW = id(100);

    it("client Owners and Members, the assigned manager and admins add logins to their clients", async () => {
      expect(await as("memberA", "aal1", async (q) => (await q(save(NEW, ORG.A)))[0].action)).toBe("add");
      expect(await as("ownerA", "aal1", async (q) => (await q(save(NEW, ORG.A)))[0].action)).toBe("add");
      expect(await as("manager1", "aal2", async (q) => (await q(save(NEW, ORG.A)))[0].action)).toBe("add");
      expect(await as("admin", "aal2", async (q) => (await q(save(NEW, ORG.B)))[0].action)).toBe("add");
    });

    it("nobody adds to another client, and staff need two-factor", async () => {
      const refused: [User, Aal, string][] = [
        ["memberA", "aal1", ORG.B], ["ownerB", "aal1", ORG.A], ["lead", "aal1", ORG.L],
        ["manager1", "aal1", ORG.A], ["manager1", "aal2", ORG.B], ["manager2", "aal2", ORG.A],
        ["admin", "aal1", ORG.A], ["super1", "aal1", ORG.A], ["anon", "aal1", ORG.A],
      ];
      for (const [user, aal, org] of refused) {
        expect(await as(user, aal, (q) => fails(q(save(NEW, org))))).toMatch(/Not allowed|permission denied/);
      }
    });

    it("a login of client B cannot be replaced by passing client A", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(save(ITEM.B, ORG.A))))).toMatch(/Not allowed/);
    });

    it("stores only sealed bytes of the right shape, under a registered key", async () => {
      const s = JSON.parse(sealedFor(ORG.A, NEW));
      const bad = [
        JSON.stringify({ ...s, kemCiphertext: Buffer.from("hunter2").toString("base64") }),  // wrong size
        JSON.stringify({ ...s, wrappedKey: "not base64 at all!" }),
        JSON.stringify({ ...s, ciphertext: undefined }),
        JSON.stringify({ ...s, v: 2 }),
        JSON.stringify("hunter2"),
      ];
      for (const sealed of bad) {
        expect(await as("ownerA", "aal1", (q) => fails(q(save(NEW, ORG.A, "Stripe", sealed))))).not.toBe(false);
      }
      expect(await as("ownerA", "aal1", (q) => fails(q(save(NEW, ORG.A, "Stripe", undefined, "b".repeat(64))))))
        .toMatch(/Unknown or retired vault key/);
      const retire = `update private.vault_keys set retired_at = now()`;
      expect(await as("ownerA", "aal1", (q) => fails(q(save(NEW, ORG.A))), retire)).toMatch(/retired/);
    });

    it("adding writes the access log, the audit log, and sealed version 1", async () => {
      const result = await as("memberA", "aal1", async (q) => {
        await q(save(NEW, ORG.A, "Mailchimp"));
        await q("reset role");
        return {
          log: await q(`select action, actor_name, actor_is_staff from public.vault_access_log where item_id = '${NEW}'`),
          audit: await q(`select action, details::text as d from public.audit_log where target_id = '${NEW}'`),
          versions: await q(`select version from private.vault_secrets where item_id = '${NEW}'`),
        };
      }, `insert into public.profiles (user_id, display_name) values ('${U.memberA}', 'Member A')`);
      // The client's own display name, as the Owner will see it in the log.
      expect(result.log).toEqual([{ action: "add", actor_name: "Member A", actor_is_staff: false }]);
      expect(result.audit.map((r) => r.action)).toEqual(["vault_items.insert"]);
      // The label is hidden in the 7-year audit log, and no sealed bytes are in it.
      expect(result.audit[0].d).not.toContain("Mailchimp");
      expect(result.audit[0].d).toContain("[redacted]");
      expect(result.versions).toEqual([{ version: 1 }]);
    });

    it("replacing adds version 2 and logs a replace", async () => {
      const result = await as("ownerA", "aal1", async (q) => {
        const action = (await q(save(ITEM.A, ORG.A, "Stripe", sealedFor(ORG.A, ITEM.A, "new-password"))))[0].action;
        await q("reset role");
        return {
          action,
          versions: (await q(`select version from private.vault_secrets where item_id = '${ITEM.A}' order by 1`)).map((r) => r.version),
          log: (await q(`select action from public.vault_access_log where item_id = '${ITEM.A}' order by id`)).map((r) => r.action),
        };
      });
      expect(result).toEqual({ action: "replace", versions: [1, 2], log: ["add", "replace"] });
    });
  });

  // ------------------------------------------------------------------
  // Revealing a login
  // ------------------------------------------------------------------
  describe("revealing a login (vault.reveal)", () => {
    it("the assigned manager, with a code from the last 5 minutes and a reason, gets the sealed secret", async () => {
      const result = await as("manager1", "aal2", async (q) => {
        await withCode(q, "manager1", 60);
        const r = (await q(reveal(ITEM.A)))[0].r as { org_id: string; key: string; sealed: Record<string, unknown> };
        await q("reset role");
        return {
          r,
          log: await q(`select action, actor_name, actor_is_staff, reason from public.vault_access_log where item_id = '${ITEM.A}' and action = 'reveal'`),
          audit: await q(`select actor_id::text, details ->> 'reason' as reason from public.audit_log where action = 'vault.reveal'`),
        };
      });
      expect(result.r.org_id).toBe(ORG.A);
      expect(result.r.key).toBe(fingerprint);
      // The server can open it with the private key (no line breaks in the base64).
      const { open } = await import("../../src/lib/crypto/seal");
      expect(open(result.r.sealed as never, keys.secretKey, ctx(ORG.A, ITEM.A))).toBe("hunter2");
      expect(result.log).toEqual([{ action: "reveal", actor_name: "Manager One", actor_is_staff: true, reason: "Fixing the payment webhook" }]);
      expect(result.audit).toEqual([{ actor_id: U.manager1, reason: "Fixing the payment webhook" }]);
    });

    it("needs a fresh code: none, or one older than 5 minutes, is refused", async () => {
      expect(await as("manager1", "aal2", (q) => fails(q(reveal(ITEM.A))))).toMatch(/fresh two-factor/);
      expect(await as("manager1", "aal2", async (q) => {
        await withCode(q, "manager1", 6 * 60);
        return fails(q(reveal(ITEM.A)));
      })).toMatch(/fresh two-factor/);
    });

    it("needs a real reason", async () => {
      expect(await as("admin", "aal2", async (q) => {
        await withCode(q, "admin", 10);
        return fails(q(reveal(ITEM.A, "because")));
      })).toMatch(/reason/);
    });

    it("clients never see a secret, and staff only for clients they reach", async () => {
      for (const user of ["ownerA", "memberA", "ownerB", "lead"] as const) {
        expect(await as(user, "aal2", async (q) => {
          await withCode(q, user, 10);
          return fails(q(reveal(ITEM.A)));
        })).toMatch(/Not allowed/);
      }
      expect(await as("manager1", "aal2", async (q) => {
        await withCode(q, "manager1", 10);
        return fails(q(reveal(ITEM.B)));
      })).toMatch(/Not allowed/);
      expect(await as("manager2", "aal2", async (q) => {
        await withCode(q, "manager2", 10);
        return fails(q(reveal(ITEM.A)));
      })).toMatch(/Not allowed/);
      expect(await as("anon", "aal1", (q) => fails(q(reveal(ITEM.A))))).toMatch(/permission denied/);
    });

    it("admins and superadmins reveal any client's login", async () => {
      for (const user of ["admin", "super1"] as const) {
        expect(await as(user, "aal2", async (q) => {
          await withCode(q, user, 10);
          return fails(q(reveal(ITEM.B)));
        })).toBe(false);
      }
    });

    it("the client's Owner sees who opened their login and when; Member and other clients do not", async () => {
      const setup = `insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id, actor_name, actor_is_staff, reason)
        values ('${ORG.A}', '${ITEM.A}', 'Stripe', 'reveal', '${U.manager1}', 'Manager One', true, 'Fixing the payment webhook')`;
      const ownerSees = await as("ownerA", "aal1",
        (q) => q("select actor_name, at is not null as has_time from public.vault_access_log where action = 'reveal'"), setup);
      expect(ownerSees).toEqual([{ actor_name: "Manager One", has_time: true }]);
      expect(await as("memberA", "aal1", (q) => count(q("select 1 from public.vault_access_log")), setup)).toBe(0);
      expect(await as("ownerB", "aal1", (q) => count(q("select 1 from public.vault_access_log where action = 'reveal'")), setup)).toBe(0);
    });
  });

  // ------------------------------------------------------------------
  // Deleting a login
  // ------------------------------------------------------------------
  describe("deleting a login (vault.delete)", () => {
    const del = (item: string) => `select public.vault_delete('${item}')`;

    it("the Owner deletes their login with every sealed version, and it is logged", async () => {
      const result = await as("ownerA", "aal1", async (q) => {
        await q(del(ITEM.A));
        await q("reset role");
        return {
          items: await count(q(`select 1 from public.vault_items where id = '${ITEM.A}'`)),
          sealed: await count(q(`select 1 from private.vault_secrets where item_id = '${ITEM.A}'`)),
          log: (await q(`select action from public.vault_access_log where item_id = '${ITEM.A}' order by id`)).map((r) => r.action),
          audit: await count(q(`select 1 from public.audit_log where action = 'vault_items.delete' and target_id = '${ITEM.A}'`)),
        };
      });
      expect(result).toEqual({ items: 0, sealed: 0, log: ["add", "delete"], audit: 1 });
    });

    it("Members, managers and other clients cannot delete; admins can", async () => {
      const refused: [User, Aal][] = [["memberA", "aal1"], ["ownerB", "aal1"], ["lead", "aal1"],
        ["manager1", "aal2"], ["manager2", "aal2"], ["admin", "aal1"], ["anon", "aal1"]];
      for (const [user, aal] of refused) {
        expect(await as(user, aal, (q) => fails(q(del(ITEM.A))))).toMatch(/Not allowed|permission denied/);
      }
      expect(await as("admin", "aal2", (q) => fails(q(del(ITEM.A))))).toBe(false);
    });
  });

  // ------------------------------------------------------------------
  // The access log and the run log are never edited
  // ------------------------------------------------------------------
  describe("never edited", () => {
    for (const t of ["public.vault_access_log", "public.automation_runs"]) {
      it(`${t}: no update or delete, by anyone, the database owner included`, async () => {
        for (const user of ["super1", "ownerA", "server"] as User[]) {
          expect(await as(user, "aal2", (q) => fails(q(`update ${t} set org_id = org_id`)))).toMatch(/permission denied/);
          expect(await as(user, "aal2", (q) => fails(q(`delete from ${t}`)))).toMatch(/permission denied/);
        }
        // Even the owner (who skips grants and row rules) is stopped by the trigger.
        for (const sql of [`update ${t} set org_id = org_id`, `delete from ${t}`, `truncate ${t}`]) {
          await h.db.query("begin");
          try {
            expect(await fails(h.db.query(sql))).toMatch(/can never be changed or deleted/);
          } finally {
            await h.db.query("rollback");
          }
        }
      });
    }
  });

  // ------------------------------------------------------------------
  // The 30-day rule
  // ------------------------------------------------------------------
  describe("the 30-day rule for saved logins", () => {
    const purge = "select public.vault_purge_expired() as n";

    it("only an admin's archive action sets when work ended", async () => {
      const ended = await as("admin", "aal2", async (q) => {
        await q(`select public.archive_organization('${ORG.A}')`);
        return (await q(`select status, work_ended_at is not null as ended from public.organizations where id = '${ORG.A}'`))[0];
      });
      expect(ended).toEqual({ status: "past", ended: true });
      for (const [user, aal] of [["manager1", "aal2"], ["ownerA", "aal1"], ["super1", "aal1"], ["admin", "aal1"]] as [User, Aal][]) {
        expect(await as(user, aal, (q) => fails(q(`select public.archive_organization('${ORG.A}')`)))).toMatch(/Not allowed/);
      }
      // The Owner may edit their company (org.settings) but not the end date.
      expect(await as("ownerA", "aal1", (q) => fails(q(`update public.organizations set work_ended_at = now() where id = '${ORG.A}'`))))
        // Blocked by the column grant (migration 001300), or by the trigger before it.
        .toMatch(/Only the archive action|permission denied/);
      expect(await as("ownerA", "aal1", (q) => fails(q(`update public.organizations set name = 'Client A Ltd' where id = '${ORG.A}'`))))
        .toBe(false);
    });

    it("deletes logins and sealed secrets 30 days after the last activity and a full warning, and nothing sooner", async () => {
      // Neither client has a project: the day counts from the last activity.
      const setup = `
        update public.vault_items set last_replaced_at = now() - interval '90 days';
        update public.organizations set last_activity_at = now() - interval '61 days' where id = '${ORG.A}';
        update public.organizations set last_activity_at = now() - interval '29 days' where id = '${ORG.B}';`;
      const result = await as("server", "aal1", async (q) => {
        await q("select * from public.retention_due()");        // writes the warnings
        expect((await q(purge))[0].n).toBe(0);                  // not sent, not run out
        await q("update public.retention_notices set sent_at = now() - interval '31 days', delete_after = now() - interval '1 day'");
        const n = (await q(purge))[0].n;
        const again = (await q(purge))[0].n;   // safe to run twice
        await q("reset role");
        return {
          n, again,
          items: (await q("select org_id::text as o from public.vault_items order by 1")).map((r) => r.o),
          sealed: (await q("select org_id::text as o from private.vault_secrets order by 1")).map((r) => r.o),
          log: await q(`select action, actor_id from public.vault_access_log where org_id = '${ORG.A}' and action = 'expired'`),
          audit: await q(`select details ->> 'deleted' as n from public.audit_log where action = 'vault.expired'`),
        };
      }, setup);
      expect(result.n).toBe(1);
      expect(result.again).toBe(0);
      expect(result.items).toEqual([ORG.B]);   // B's 30 days are not up yet, warning or not
      expect(result.sealed).toEqual([ORG.B]);  // no sealed secret or wrapped key of A is left
      expect(result.log).toEqual([{ action: "expired", actor_id: null }]);
      expect(result.audit).toEqual([{ n: "1" }]);
    });

    it("an organization whose work has not ended keeps its logins", async () => {
      expect(await as("server", "aal1", async (q) => (await q(purge))[0].n)).toBe(0);
    });

    it("only the server's job may run it", async () => {
      for (const user of ["super1", "admin", "ownerA", "anon"] as User[]) {
        expect(await as(user, "aal2", (q) => fails(q(purge)))).toMatch(/permission denied/);
      }
    });
  });

  // ------------------------------------------------------------------
  // Run logging
  // ------------------------------------------------------------------
  describe("run logging", () => {
    const record = (auto: string, runId: string, tasks = 4) =>
      `select * from public.record_automation_run('${auto}', '${runId}', 'success', ${tasks}, null, now())`;

    it("the server looks up a key by its id; nobody else can", async () => {
      const rows = await as("server", "aal1", (q) => q(`select * from public.automation_key_lookup('${KEY_A}')`));
      expect(rows).toEqual([{ automation_id: AUTO.A, org_id: ORG.A, token_hash: HASH_A, status: "active" }]);
      expect(await as("server", "aal1", (q) => q(`select * from public.automation_key_lookup('${id(999)}')`))).toEqual([]);
      for (const user of ["super1", "manager1", "ownerA", "anon"] as User[]) {
        expect(await as(user, "aal2", (q) => fails(q(`select * from public.automation_key_lookup('${KEY_A}')`)))).toMatch(/permission denied/);
      }
    });

    it("the server stores a run once, with minutes saved worked out", async () => {
      const result = await as("server", "aal1", async (q) => {
        const first = (await q(record(AUTO.A, "run-1", 4)))[0];
        const second = (await q(record(AUTO.A, "run-1", 99)))[0];
        const rows = await q(`select tasks_done, minutes_saved::text as m, org_id::text as o from public.automation_runs where external_id = 'run-1'`);
        return { first, second, rows };
      });
      expect(result.first.duplicate).toBe(false);
      expect(result.second).toEqual({ run_id: result.first.run_id, duplicate: true });
      expect(result.rows).toEqual([{ tasks_done: 4, m: "10.00", o: ORG.A }]);   // 4 tasks x 2.5 minutes
    });

    it("refuses reports from a retired automation, and bad values", async () => {
      expect(await as("server", "aal1", (q) => fails(q(record(AUTO.A_retired, "r"))))).toMatch(/does not accept/);
      expect(await as("server", "aal1", (q) => fails(q(record(AUTO.A, "has spaces"))))).toMatch(/check/);
      expect(await as("server", "aal1", (q) => fails(q(record(AUTO.A, "r", -1))))).toMatch(/check/);
    });

    it("browsers cannot store runs, staff and clients included", async () => {
      for (const user of ["super1", "manager1", "ownerA", "anon"] as User[]) {
        expect(await as(user, "aal2", (q) => fails(q(record(AUTO.A, "r"))))).toMatch(/permission denied/);
      }
    });

    it("projects.manage issues an automation's key, keeping only the hash", async () => {
      const issue = (auto: string) => `select public.issue_automation_key('${auto}', '${id(30)}', '${"c".repeat(64)}')`;
      const stored = await as("manager1", "aal2", async (q) => {
        await q(issue(AUTO.A));
        await q("reset role");
        return {
          keys: await q(`select key_id::text, token_hash from private.automation_keys where automation_id = '${AUTO.A}'`),
          audit: await q(`select details::text as d from public.audit_log where action = 'automations.key_issued'`),
        };
      });
      expect(stored.keys).toEqual([{ key_id: id(30), token_hash: "c".repeat(64) }]);  // replaced the old key
      expect(stored.audit[0].d).not.toContain("c".repeat(64));
      const refused: [User, Aal, string][] = [["ownerA", "aal1", AUTO.A], ["memberA", "aal1", AUTO.A],
        ["manager1", "aal1", AUTO.A], ["manager1", "aal2", AUTO.B], ["manager2", "aal2", AUTO.A]];
      for (const [user, aal, auto] of refused) {
        expect(await as(user, aal, (q) => fails(q(issue(auto))))).toMatch(/Not allowed/);
      }
      expect(await as("ownerA", "aal1", (q) => fails(q(`select public.issue_automation_key('${AUTO.A}', '${id(31)}', 'not-a-hash')`))))
        .toMatch(/Not allowed/);
      expect(await as("admin", "aal2", (q) => fails(q(`select public.issue_automation_key('${AUTO.A}', '${id(31)}', 'not-a-hash')`))))
        .toMatch(/check/);
    });

    it("automations: projects.manage adds and edits them for its own clients; clients cannot", async () => {
      const add = (org: string) => `insert into public.automations (org_id, name, minutes_per_task) values ('${org}', 'New bot', 3)`;
      expect(await as("manager1", "aal2", (q) => fails(q(add(ORG.A))))).toBe(false);
      expect(await as("manager1", "aal2", (q) => fails(q(add(ORG.B))))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) =>
        count(q(`update public.automations set minutes_per_task = 99 where id = '${AUTO.A}' returning 1`)))).toBe(0);
      // An automation never moves to another client.
      expect(await as("admin", "aal2", (q) => fails(q(`update public.automations set org_id = '${ORG.B}' where id = '${AUTO.A}'`))))
        .toMatch(/permission denied/);
      // One with runs cannot be deleted (retire it instead).
      expect(await as("admin", "aal2", (q) => fails(q(`delete from public.automations where id = '${AUTO.A}'`))))
        .toMatch(/foreign key/);
    });
  });

  // ------------------------------------------------------------------
  // View as client: read-only, and vault contents hidden
  // ------------------------------------------------------------------
  describe("view as client", () => {
    let headers: Record<string, string>;
    beforeAll(async () => {
      const session = await as("super1", "aal2", async (q) => {
        const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking the run log for the client"]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return sid;
      });
      headers = { "x-view-as": session };
    });
    const viewing = <T>(fn: (q: Query) => Promise<T>) => as("super1", "aal2", async (q) => {
      // A code entered just now, so only the view-as rule can refuse a reveal.
      await withCode(q, "super1", 10);
      return fn(q);
    }, undefined, headers);

    it("sees A's automations and runs only, and no vault labels or access log", async () => {
      expect(await viewing(async (q) => (await q("select distinct org_id::text as o from public.automations")).map((r) => r.o))).toEqual([ORG.A]);
      expect(await viewing(async (q) => (await q("select distinct org_id::text as o from public.automation_runs")).map((r) => r.o))).toEqual([ORG.A]);
      expect(await viewing((q) => count(q("select 1 from public.vault_items")))).toBe(0);
      expect(await viewing((q) => count(q("select 1 from public.vault_access_log")))).toBe(0);
    });

    it("cannot save, reveal or delete a login, archive, issue a key or add an automation", async () => {
      expect(await viewing((q) => fails(q(save(id(200), ORG.A))))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(reveal(ITEM.A))))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(`select public.vault_delete('${ITEM.A}')`)))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(`select public.archive_organization('${ORG.A}')`)))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(`select public.issue_automation_key('${AUTO.A}', '${id(40)}', '${"d".repeat(64)}')`)))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(`insert into public.automations (org_id, name) values ('${ORG.A}', 'x')`)))).toMatch(/row-level security/);
    });
  });
});
