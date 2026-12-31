// Stage 2 AI foundation (migration 20261212102000_ai_foundation.sql).
// Proves, for every new table, who reads and who writes: the starting rows,
// sealed provider keys that no API role can read, the never-edited cost log
// and cap events, the running monthly total, and both safety locks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";
import { generateMasterKeys, seal } from "../../src/lib/crypto/seal";

const h = createHarness("portal_test_ai_foundation");
const keys = generateMasterKeys();
let fingerprint = "";
let viewAsHeaders: Record<string, string> = {};
const VIEW_AS = "e0000000-0000-4000-8000-0000000000aa";
const CONV = "f0000000-0000-4000-8000-000000000001";

const count = async (p: Promise<unknown[]>) => (await p).length;
const modelId = async (q: Query, api: string) =>
  (await q(`select id from public.llm_models where api_model_id = '${api}'`))[0].id as string;

// A usage row for Claude Haiku 5.5 ($0.10 / $0.50 / $0.01 per million):
// 1,000 fresh input + 2,000 cached + 400 output = 100 + 20 + 200 micro-dollars = 320.
const usageInsert = (cost = 320, conv: string | null = CONV, at = "now()") => `
  insert into public.ai_usage (at, job, conversation_id, model_id, input_tokens, cached_input_tokens, output_tokens,
    first_reply_ms, input_micro_usd, output_micro_usd, cached_micro_usd, cost_micro_usd)
  select ${at}, 'background', ${conv ? `'${conv}'` : "null"}, id, 1000, 2000, 400, 350,
         input_micro_usd, output_micro_usd, cached_micro_usd, ${cost}
    from public.llm_models where api_model_id = 'claude-haiku-5-5'`;
const convInsert = `
  insert into public.ai_conversations (id, job, model_id)
  select '${CONV}', 'background', id from public.llm_models where api_model_id = 'claude-haiku-5-5'`;

const providerSave = (sealed = seal("sk-test-key-abcd1234", keys.publicKey, "miodio-llm/provider:anthropic")) =>
  `select public.llm_provider_save('anthropic', '1234', '${fingerprint}', '${JSON.stringify(sealed)}'::jsonb) as action`;

describe.skipIf(!ADMIN_URL)("AI foundation", () => {
  beforeAll(async () => {
    await h.setup();
    fingerprint = (await h.db.query("select public.vault_register_key($1) as f", [keys.publicKey])).rows[0].f;
    // A live view-as session for super1 (viewing client A).
    await h.db.query(`insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason)
      values ('${VIEW_AS}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking the AI pages as a client')`);
    viewAsHeaders = { "x-view-as": VIEW_AS };
  }, 120_000);
  afterAll(() => h.teardown());

  describe("starting rows", () => {
    it("seeds the nine models with their prices and check date, and no provider keys", async () => {
      const rows = await h.as("server", "aal1", (q) => q(
        "select provider, api_model_id, input_micro_usd::int i, output_micro_usd::int o, cached_micro_usd::int c, prices_checked_on::text d from public.llm_models order by api_model_id collate \"C\""));
      expect(rows).toEqual([
        { provider: "anthropic", api_model_id: "claude-fable-5-2", i: 8000000, o: 40000000, c: 200000, d: "2026-12-08" },
        { provider: "anthropic", api_model_id: "claude-haiku-5-5", i: 100000, o: 500000, c: 10000, d: "2026-12-08" },
        { provider: "anthropic", api_model_id: "claude-opus-5-5", i: 4000000, o: 20000000, c: 200000, d: "2026-12-08" },
        { provider: "anthropic", api_model_id: "claude-sonnet-5-5", i: 2000000, o: 10000000, c: 100000, d: "2026-12-08" },
        { provider: "google", api_model_id: "gemini-4-hydrogen", i: 1500000, o: 7500000, c: 75000, d: "2026-12-08" },
        { provider: "google", api_model_id: "gemini-4-neon", i: 3000000, o: 15000000, c: 150000, d: "2026-12-08" },
        // Added by 20261231160000_website_chat_helium.sql.
        { provider: "google", api_model_id: "gemini-helium", i: 1500000, o: 7500000, c: 75000, d: "2026-12-31" },
        { provider: "openai", api_model_id: "gpt-6-luna", i: 100000, o: 500000, c: 10000, d: "2026-12-08" },
        { provider: "openai", api_model_id: "gpt-6.2-sol", i: 2000000, o: 10000000, c: 100000, d: "2026-12-08" },
      ]);
      expect((await h.db.query("select count(*)::int n from private.llm_providers")).rows[0].n).toBe(0);
    });

    it("assigns each job its default and backup as the spec says", async () => {
      const rows = (await h.db.query(`
        select a.job, m.api_model_id as model, b.api_model_id as backup, a.keep_own_on_saver as keep
          from public.llm_assignments a left join public.llm_models m on m.id = a.model_id
          left join public.llm_models b on b.id = a.backup_model_id order by a.job`)).rows;
      expect(rows).toEqual([
        { job: "assistant", model: "gpt-6.2-sol", backup: "gemini-4-hydrogen", keep: false },
        { job: "background", model: "claude-haiku-5-5", backup: "gpt-6-luna", keep: true },
        { job: "intake_chat", model: "gemini-helium", backup: "claude-opus-5-5", keep: false },
        { job: "new_work_interview", model: "gpt-6.2-sol", backup: "gemini-4-hydrogen", keep: false },
        { job: "quote_draft", model: null, backup: null, keep: false },
        { job: "session_brief", model: "gemini-4-neon", backup: "claude-opus-5-5", keep: false },
        // Added by 20261213106000_translations.sql: the same models as background jobs.
        { job: "translation", model: "claude-haiku-5-5", backup: "gpt-6-luna", keep: true },
      ]);
    });

    it("starts at a $150 cap, alerts at 50% and 80%, saver Sonnet 5.5 from 80%, $2.00 per conversation", async () => {
      const [s] = (await h.db.query(`
        select s.monthly_cap_cents cap, s.alert_percents alerts, s.saver_percent saver, s.conversation_limit_cents lim,
               d.api_model_id def, b.api_model_id backup, v.api_model_id saver_model
          from public.ai_settings s join public.llm_models d on d.id = s.default_model_id
          join public.llm_models b on b.id = s.backup_model_id join public.llm_models v on v.id = s.saver_model_id`)).rows;
      expect(s).toEqual({ cap: 15000, alerts: [50, 80], saver: 80, lim: 200, def: "claude-opus-5-5",
        backup: "claude-sonnet-5-5", saver_model: "claude-sonnet-5-5" });
    });
  });

  describe("models, assignments, settings and prompts", () => {
    it("the team reads them after two-factor; clients and visitors do not", async () => {
      expect(await h.as("manager2", "aal2", (q) => count(q("select 1 from public.llm_models")))).toBe(9);
      expect(await h.as("manager2", "aal2", (q) => count(q("select 1 from public.llm_assignments")))).toBe(7);
      expect(await h.as("manager2", "aal2", (q) => count(q("select 1 from public.ai_settings")))).toBe(1);
      expect(await h.as("manager2", "aal1", (q) => count(q("select 1 from public.llm_models")))).toBe(0);
      expect(await h.as("ownerA", "aal1", (q) => count(q("select 1 from public.llm_models")))).toBe(0);
      expect(await h.as("ownerA", "aal1", (q) => count(q("select 1 from public.ai_settings")))).toBe(0);
      expect(await h.as("anon", "aal1", (q) => fails(q("select 1 from public.llm_models")))).toMatch(/permission denied/);
    });

    it("only llm.manage (superadmins, two-factor) changes prices, assignments and settings", async () => {
      const price = "update public.llm_models set input_micro_usd = 1 where api_model_id = 'claude-opus-5-5' returning id";
      const assign = "update public.llm_assignments set keep_own_on_saver = true where job = 'assistant' returning job";
      const cap = "update public.ai_settings set monthly_cap_cents = 20000 returning id";
      for (const sql of [price, assign, cap]) {
        expect(await h.as("admin", "aal2", (q) => count(q(sql)))).toBe(0);
        expect(await h.as("manager1", "aal2", (q) => count(q(sql)))).toBe(0);
        expect(await h.as("super1", "aal1", (q) => count(q(sql)))).toBe(0);
        expect(await h.as("super1", "aal2", (q) => count(q(sql)))).toBe(1);
        // Read-only while viewing as a client: the row is out of reach.
        expect(await h.as("super1", "aal2", (q) => count(q(sql)), undefined, viewAsHeaders)).toBe(0);
      }
    });

    it("a price change is audited and the model's identity cannot be edited", async () => {
      const audited = await h.as("super1", "aal2", async (q) => {
        await q("update public.llm_models set output_micro_usd = 21000000 where api_model_id = 'claude-opus-5-5'");
        return q("select action from public.audit_log where target_table = 'llm_models'");
      });
      expect(audited.map((r) => r.action)).toContain("llm_models.update");
      expect(await h.as("super1", "aal2", (q) => fails(
        q("update public.llm_models set api_model_id = 'x-model' where api_model_id = 'claude-opus-5-5'")))).toMatch(/permission denied/);
      expect(await h.as("super1", "aal2", (q) => fails(
        q("delete from public.llm_models where api_model_id = 'claude-opus-5-5'")))).toMatch(/permission denied/);
      expect(await h.as("super1", "aal2", (q) => fails(
        q("insert into public.llm_assignments (job) values ('assistant')")))).toMatch(/permission denied/);
    });

    it("prompts: the team reads, llm.manage adds a version, nobody edits one", async () => {
      // (Version 1 of intake_chat.fit_rules is seeded by 20261212105000_intake_chat.sql.)
      const add = "insert into public.ai_prompts (key, version, body) values ('intake_chat.fit_rules', 99, 'Be kind.') returning id";
      expect(await h.as("admin", "aal2", (q) => fails(q(add)))).toMatch(/row-level security/);
      expect(await h.as("super1", "aal2", async (q) => {
        await q(add);
        return fails(q("update public.ai_prompts set body = 'changed'"));
      })).toMatch(/permission denied/);
      // Even the table owner is refused by the never-edited trigger.
      await h.db.query("begin");
      try {
        await h.db.query("insert into public.ai_prompts (key, version, body) values ('x.y', 1, 'text')");
        expect(await fails(h.db.query("delete from public.ai_prompts"))).toMatch(/never be changed/);
      } finally {
        await h.db.query("rollback");
      }
    });
  });

  describe("the cost log, conversations and the monthly total", () => {
    it("the server writes a usage row; the month and the conversation add it up", async () => {
      const [month, conv] = await h.as("server", "aal1", async (q) => {
        await q(convInsert);
        await q(usageInsert());
        await q(usageInsert());
        return [
          (await q("select cost_micro_usd::int c, calls from public.ai_monthly_spend where month = date_trunc('month', now() at time zone 'UTC')::date"))[0],
          (await q(`select cost_micro_usd::int c, calls from public.ai_conversations where id = '${CONV}'`))[0],
        ];
      });
      expect(month).toEqual({ c: 640, calls: 2 });
      expect(conv).toEqual({ c: 640, calls: 2 });
    });

    it("a call in another month goes in that month's total (calendar month, UTC)", async () => {
      const rows = await h.as("server", "aal1", async (q) => {
        await q(usageInsert(320, null, "'2026-11-30T23:59:00Z'"));
        await q(usageInsert(320, null, "'2026-12-01T00:00:00Z'"));
        return q("select month::text m, cost_micro_usd::int c from public.ai_monthly_spend where month in ('2026-11-01', '2026-12-01') order by 1");
      });
      expect(rows[0]).toEqual({ m: "2026-11-01", c: 320 });
      expect(rows[1].m).toBe("2026-12-01");
    });

    it("the cost must match the tokens and prices on the row", async () => {
      expect(await h.as("server", "aal1", (q) => fails(q(usageInsert(999, null))))).toMatch(/ai_usage_cost_matches/);
    });

    it("usage rows are never edited, not even by the server", async () => {
      const err = await h.as("server", "aal1", async (q) => {
        await q(usageInsert(320, null));
        return fails(q("update public.ai_usage set cost_micro_usd = 0"));
      });
      expect(err).toMatch(/permission denied|never be changed/);
      const del = await h.as("server", "aal1", async (q) => {
        await q(usageInsert(320, null));
        return fails(q("delete from public.ai_usage"));
      });
      expect(del).toMatch(/permission denied|never be changed/);
      // Even the table owner is refused by the trigger.
      await h.db.query("begin");
      try {
        await h.db.query(usageInsert(320, null));
        expect(await fails(h.db.query("update public.ai_usage set job = 'assistant'"))).toMatch(/never be changed/);
      } finally {
        await h.db.query("rollback");
      }
    });

    it("llm.manage and ops.view read the cost log; managers and clients do not; nobody writes it", async () => {
      const setup = `${convInsert}; ${usageInsert()};`;
      const read = (user: "super1" | "admin" | "manager1" | "ownerA", aal: "aal1" | "aal2") => h.as(user, aal, async (q) => [
        await count(q("select 1 from public.ai_usage")),
        await count(q("select 1 from public.ai_conversations")),
        await count(q("select 1 from public.ai_monthly_spend")),
        await count(q("select 1 from public.ai_usage_totals(now() - interval '1 day', now() + interval '1 day')")),
      ], setup);
      expect(await read("super1", "aal2")).toEqual([1, 1, 1, 1]);
      expect(await read("admin", "aal2")).toEqual([1, 1, 1, 1]);     // ops.view
      expect(await read("admin", "aal1")).toEqual([0, 0, 0, 0]);
      expect(await read("manager1", "aal2")).toEqual([0, 0, 0, 0]);
      expect(await read("ownerA", "aal1")).toEqual([0, 0, 0, 0]);
      for (const sql of [usageInsert(), convInsert, "insert into public.ai_monthly_spend (month) values ('2027-01-01')"]) {
        expect(await h.as("super1", "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
      expect(await h.as("super1", "aal2", (q) => fails(q("update public.ai_monthly_spend set cost_micro_usd = 0")))).toMatch(/permission denied/);
    });

    it("the totals per model add up the month", async () => {
      const [row] = await h.as("super1", "aal2", (q) =>
        q("select calls::int, cost_micro_usd::int cost from public.ai_usage_totals(now() - interval '1 day', now() + interval '1 day', 'background')"),
        `${usageInsert(320, null)}; ${usageInsert(320, null)};`);
      expect(row).toEqual({ calls: 2, cost: 640 });
    });
  });

  describe("cap events", () => {
    const record = (event: string) =>
      `select public.ai_record_cap_event('2026-12-01', '${event}', 7500000, 15000) as fired`;

    it("fire once a month per event, with an audit entry, and a copy on the month's row", async () => {
      const result = await h.as("server", "aal1", async (q) => ({
        first: (await q(record("alert_50")))[0].fired,
        again: (await q(record("alert_50")))[0].fired,
        other: (await q(record("alert_80")))[0].fired,
        events: (await q("select events from public.ai_monthly_spend where month = '2026-12-01'"))[0].events,
        audit: await count(q("select 1 from public.audit_log where action = 'ai.cap_event'")),
      }));
      expect(result).toEqual({ first: true, again: false, other: true, events: ["alert_50", "alert_80"], audit: 2 });
    });

    it("only llm.manage reads them; nobody edits them; only the server records them", async () => {
      const setup = `select public.ai_record_cap_event('2026-12-01', 'paused', 15000000, 15000);`;
      expect(await h.as("super1", "aal2", (q) => count(q("select 1 from public.ai_cap_events")), setup)).toBe(1);
      expect(await h.as("admin", "aal2", (q) => count(q("select 1 from public.ai_cap_events")), setup)).toBe(0);
      expect(await h.as("super1", "aal2", (q) => fails(q(record("resumed"))))).toMatch(/permission denied/);
      expect(await h.as("server", "aal1", (q) => fails(q("update public.ai_cap_events set event = 'resumed'")), setup))
        .toMatch(/permission denied|never be changed/);
      expect(await h.as("server", "aal1", (q) => fails(q(record("bogus"))))).toMatch(/check constraint/);
    });

    it("alerts go to the team members who hold llm.manage (the two superadmins)", async () => {
      const ids = (await h.as("server", "aal1", (q) => q("select user_id from public.ai_alert_recipients()"))).map((r) => r.user_id).sort();
      expect(ids).toEqual([U.super1, U.super2].sort());
      expect(await h.as("super1", "aal2", (q) => fails(q("select * from public.ai_alert_recipients()")))).toMatch(/permission denied/);
    });
  });

  describe("provider keys", () => {
    it("a superadmin saves a sealed key; the list shows the last 4 characters only", async () => {
      const result = await h.as("super1", "aal2", async (q) => ({
        add: (await q(providerSave()))[0].action,
        replace: (await q(providerSave()))[0].action,
        list: await q("select provider, key_last4, added_by_name from public.llm_provider_list()"),
        audit: (await q("select action, details from public.audit_log where target_table = 'llm_providers' order by id")),
      }));
      expect(result.add).toBe("add");
      expect(result.replace).toBe("replace");
      expect(result.list).toEqual([{ provider: "anthropic", key_last4: "1234", added_by_name: "Super One" }]);
      expect(result.audit.map((a) => a.action)).toEqual(["llm_providers.add", "llm_providers.replace"]);
      expect(JSON.stringify(result.audit)).not.toContain("sk-test");
    });

    it("admins, managers, superadmins without two-factor and anyone viewing as a client are refused", async () => {
      for (const [user, aal] of [["admin", "aal2"], ["manager1", "aal2"], ["super1", "aal1"], ["ownerA", "aal1"]] as const) {
        expect(await h.as(user, aal, (q) => fails(q(providerSave())))).toMatch(/Not allowed/);
        expect(await h.as(user, aal, (q) => fails(q("select * from public.llm_provider_list()")))).toMatch(/Not allowed/);
      }
      expect(await h.as("super1", "aal2", (q) => fails(q(providerSave())), undefined, viewAsHeaders)).toMatch(/Not allowed/);
      expect(await h.as("anon", "aal1", (q) => fails(q(providerSave())))).toMatch(/permission denied/);
    });

    it("refuses anything that is not a sealed key of the right sizes", async () => {
      const bad = { v: 1, kemCiphertext: "AAAA", wrappedKey: "AAAA", wrapIv: "AAAA", iv: "AAAA", ciphertext: "AAAA" };
      expect(await h.as("super1", "aal2", (q) => fails(q(providerSave(bad as never))))).toMatch(/check constraint|null value/);
    });

    it("no API role reads the key table; only the server gets the sealed key, and never the plain one", async () => {
      for (const user of ["super1", "server"] as const) {
        expect(await h.as(user, "aal2", (q) => fails(q("select * from private.llm_providers")))).toMatch(/permission denied/);
      }
      const setup = `select set_config('request.jwt.claims', '{"sub":"${U.super1}","aal":"aal2","role":"authenticated"}', true);
        ${providerSave()}; select set_config('request.jwt.claims', '', true);`;
      const [row] = await h.as("server", "aal1", (q) => q("select public.llm_provider_sealed('anthropic') as s"), setup);
      const sealed = row.s as { key: string; sealed: Record<string, string> };
      expect(sealed.key).toBe(fingerprint);
      expect(Object.keys(sealed.sealed).sort()).toEqual(["ciphertext", "iv", "kemCiphertext", "v", "wrapIv", "wrappedKey"]);
      expect(JSON.stringify(row.s)).not.toContain("sk-test");
      expect(await h.as("super1", "aal2", (q) => fails(q("select public.llm_provider_sealed('anthropic')")))).toMatch(/permission denied/);
    });

    it("a superadmin removes a key, with an audit entry", async () => {
      const result = await h.as("super1", "aal2", async (q) => {
        await q(providerSave());
        await q("select public.llm_provider_remove('anthropic')");
        return {
          left: await count(q("select 1 from public.llm_provider_list()")),
          audit: (await q("select action from public.audit_log where action = 'llm_providers.remove'")).length,
        };
      });
      expect(result).toEqual({ left: 0, audit: 1 });
      expect(await h.as("admin", "aal2", (q) => fails(q("select public.llm_provider_remove('anthropic')")))).toMatch(/Not allowed/);
    });
  });

  it("the seed-only helper is gone, and the server can look a model up by its API id", async () => {
    expect((await h.db.query("select count(*)::int n from pg_proc where proname = 'llm_model_id'")).rows[0].n).toBe(0);
    expect(await h.as("server", "aal1", (q) => modelId(q, "gpt-6-luna"))).toMatch(/^[0-9a-f-]{36}$/);
  });
});
