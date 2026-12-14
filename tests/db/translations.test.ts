// Database tests for the translation workflow
// (migration 20261213106000_translations.sql):
//   * ui_translations: everyone (signed out too) reads APPROVED rows only;
//     drafts only content.manage; only content.manage (admins, superadmins,
//     after two-factor, not while viewing as) adds, changes and removes;
//   * the database fills in who approved and when (nobody can type it);
//   * the checks: no English rows, a real hash, a sensible key;
//   * user_settings.language takes "es" (and only known languages);
//   * help_articles.source_hash is written by content.manage only;
//   * the AI job "translation": its assignment, conversations and usage rows
//     are allowed, and its instructions are seeded;
//   * the audit log records changes.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_translations");
const as = h.as;
const HASH = "a".repeat(64);

const seed = `
  insert into public.ui_translations (language, key, text, source_text, source_hash, status) values
    ('es', 'meta.title', 'Portal aprobado', 'MioDio portal', '${HASH}', 'approved'),
    ('es', 'meta.description', 'Borrador', 'Description', '${HASH}', 'draft');
`;
const keys = async (q: Query) =>
  (await q("select key from public.ui_translations order by key")).map((r) => r.key);
const add = (key: string, status = "draft") =>
  `insert into public.ui_translations (language, key, text, source_text, source_hash, status)
   values ('es', '${key}', 'Hola', 'Hello', '${HASH}', '${status}') returning id`;

describe.skipIf(!ADMIN_URL)("translations", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("who reads ui_translations", () => {
    it("signed-out visitors, clients, leads and managers read approved rows only", async () => {
      expect(await as("anon", "aal1", keys)).toEqual(["meta.title"]);
      for (const u of ["ownerA", "memberA", "lead"] as const) expect(await as(u, "aal1", keys), u).toEqual(["meta.title"]);
      expect(await as("manager1", "aal2", keys)).toEqual(["meta.title"]);
    });

    it("content.manage also reads drafts, after two-factor", async () => {
      expect(await as("admin", "aal2", keys)).toEqual(["meta.description", "meta.title"]);
      expect(await as("super1", "aal2", keys)).toEqual(["meta.description", "meta.title"]);
      expect(await as("admin", "aal1", keys)).toEqual([]);
    });
  });

  describe("who writes ui_translations", () => {
    it("only content.manage adds, after two-factor and not while viewing as", async () => {
      expect(await as("admin", "aal2", async (q) => (await q(add("client.nav.home"))).length)).toBe(1);
      expect(await as("super1", "aal2", async (q) => (await q(add("client.nav.home"))).length)).toBe(1);
      for (const [u, aal] of [["manager1", "aal2"], ["ownerA", "aal1"], ["lead", "aal1"], ["admin", "aal1"]] as const) {
        expect(await fails(as(u, aal, (q) => q(add("client.nav.home")))), u).toMatch(/row-level security/);
      }
      expect(await fails(as("anon", "aal1", (q) => q(add("client.nav.home"))))).toMatch(/permission denied/);
    });

    it("only content.manage changes and removes", async () => {
      const change = "update public.ui_translations set text = 'x' where key = 'meta.title' returning id";
      const remove = "delete from public.ui_translations where key = 'meta.title' returning id";
      expect(await as("admin", "aal2", async (q) => (await q(change)).length)).toBe(1);
      expect(await as("admin", "aal2", async (q) => (await q(remove)).length)).toBe(1);
      // Others: the rules hide the row (nothing changes), or the right is missing.
      expect(await as("manager1", "aal2", async (q) => (await q(change)).length)).toBe(0);
      expect(await as("ownerA", "aal1", async (q) => (await q(remove)).length)).toBe(0);
      expect(await fails(as("anon", "aal1", (q) => q(change)))).toMatch(/permission denied/);
    });

    it("nobody can write the approval stamp or the times", async () => {
      const sql = `update public.ui_translations set approved_by = '${U.admin}' where key = 'meta.title'`;
      expect(await fails(as("super1", "aal2", (q) => q(sql)))).toMatch(/permission denied/);
    });
  });

  describe("the approval stamp", () => {
    it("is filled in from the signed-in person when a row is approved, and cleared on draft", async () => {
      const result = await as("admin", "aal2", async (q) => {
        await q("update public.ui_translations set status = 'approved' where key = 'meta.description'");
        const [approved] = await q("select approved_by, approved_at is not null as at, updated_by from public.ui_translations where key = 'meta.description'");
        await q("update public.ui_translations set status = 'draft' where key = 'meta.description'");
        const [draft] = await q("select approved_by, approved_at from public.ui_translations where key = 'meta.description'");
        return { approved, draft };
      });
      expect(result.approved).toEqual({ approved_by: U.admin, at: true, updated_by: U.admin });
      expect(result.draft).toEqual({ approved_by: null, approved_at: null });
    });
  });

  describe("checks", () => {
    const bad = (values: string) => `insert into public.ui_translations (language, key, text, source_text, source_hash) values ${values}`;
    it("refuses English rows, unknown languages, odd keys, bad hashes and empty text", async () => {
      for (const v of [
        `('en', 'a.b', 'x', 'x', '${HASH}')`,
        `('fr', 'a.b', 'x', 'x', '${HASH}')`,
        `('es', 'a..b', 'x', 'x', '${HASH}')`,
        `('es', 'a b', 'x', 'x', '${HASH}')`,
        `('es', 'a.b', 'x', 'x', 'nothex')`,
        `('es', 'a.b', '', 'x', '${HASH}')`,
      ]) {
        expect(await fails(as("super1", "aal2", (q) => q(bad(v)))), v).toMatch(/check constraint/);
      }
    });

    it("one row per language and key", async () => {
      expect(await fails(as("super1", "aal2", (q) => q(add("meta.title"))))).toMatch(/duplicate key/);
    });
  });

  describe("the saved language", () => {
    it("people save Spanish for themselves; unknown languages are refused", async () => {
      const save = (lang: string) => `insert into public.user_settings (user_id, language) values ('${U.ownerA}', '${lang}')
        on conflict (user_id) do update set language = excluded.language returning language`;
      expect(await as("ownerA", "aal1", async (q) => (await q(save("es")))[0].language)).toBe("es");
      expect(await fails(as("ownerA", "aal1", (q) => q(save("fr"))))).toMatch(/check constraint/);
      // Someone else's setting: refused.
      expect(await fails(as("memberA", "aal1", (q) => q(save("es"))))).toMatch(/row-level security/);
    });
  });

  describe("help pages remember their English source", () => {
    const sql = `update public.help_articles set source_hash = '${HASH}' where slug = 'pay-an-invoice' returning id`;
    it("content.manage writes source_hash; others cannot", async () => {
      expect(await as("admin", "aal2", async (q) => (await q(sql)).length)).toBe(1);
      expect(await as("manager1", "aal2", async (q) => (await q(sql)).length)).toBe(0);
      expect(await fails(as("admin", "aal2", (q) => q("update public.help_articles set source_hash = 'x'")))).toMatch(/check constraint/);
    });

    it("a Spanish draft page with the same slug can be added and published", async () => {
      const n = await as("admin", "aal2", async (q) => {
        await q(`insert into public.help_articles (slug, language, audience, title, body, source_hash)
                 values ('pay-an-invoice', 'es', 'client', 'Cómo pagar una factura', 'Texto', '${HASH}')`);
        return (await q("update public.help_articles set published = true where slug = 'pay-an-invoice' and language = 'es' returning id")).length;
      });
      expect(n).toBe(1);
    });
  });

  describe("the AI job 'translation'", () => {
    it("has Haiku 5.5 with backup GPT-6 Luna and keeps its model on the saver", async () => {
      const { rows } = await h.db.query(`
        select m.api_model_id model, b.api_model_id backup, a.keep_own_on_saver keep from public.llm_assignments a
          join public.llm_models m on m.id = a.model_id join public.llm_models b on b.id = a.backup_model_id
         where a.job = 'translation'`);
      expect(rows).toEqual([{ model: "claude-haiku-5-5", backup: "gpt-6-luna", keep: true }]);
    });

    it("conversations and usage rows may use the job", async () => {
      await h.db.query("begin");
      try {
        const { rows: [c] } = await h.db.query(`insert into public.ai_conversations (job, model_id)
          select 'translation', id from public.llm_models where api_model_id = 'claude-haiku-5-5' returning id`);
        await h.db.query(`insert into public.ai_usage (job, conversation_id, model_id, input_tokens, cached_input_tokens,
            output_tokens, input_micro_usd, output_micro_usd, cached_micro_usd, cost_micro_usd)
          select 'translation', '${c.id}', id, 0, 0, 0, 0, 0, 0, 0 from public.llm_models where api_model_id = 'claude-haiku-5-5'`);
        expect(await fails(h.db.query("insert into public.ai_conversations (job, model_id) select 'nope', id from public.llm_models limit 1")))
          .toMatch(/check constraint/);
      } finally {
        await h.db.query("rollback");
      }
    });

    it("has versioned instructions", async () => {
      // Version 1, then version 2 from the Strategy Session rename.
      const { rows } = await h.db.query("select version, body from public.ai_prompts where key = 'translation.instructions' order by version");
      expect(rows.map((r) => r.version)).toEqual([1, 2]);
      expect(rows[0].body).toContain("placeholder");
      expect(rows[1].body).toContain("Strategy Session");
      expect(rows[1].body).not.toContain("Clarity Session");
    });
  });

  describe("audit", () => {
    it("records an approval", async () => {
      const actions = await as("super1", "aal2", async (q) => {
        await q(add("client.nav.files", "approved"));
        return (await q("select action from public.audit_log where target_table = 'ui_translations'")).map((r) => r.action);
      });
      expect(actions).toContain("ui_translations.insert");
    });
  });
});
