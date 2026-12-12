// Database tests for the help center (migration 20261212108000_help_center.sql):
//   * who reads which help pages: signed-out visitors only published public
//     ones; leads public and lead; clients public and client; the team every
//     published page; drafts only content.manage (admins, superadmins);
//   * only content.manage adds, edits, publishes and removes pages, and only
//     after two-factor;
//   * the search function: matches any word, best first, respects the
//     reading rules and the audience filter, and is safe with odd input;
//   * the starter pages and the assistant's instructions version 2;
//   * the audit log records changes without the page text.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_help_center");
const as = h.as;

// Test pages, all with a made-up word ("zebrafish") so the starter pages
// never get in the way of the counts.
const seed = `
  insert into public.help_articles (slug, audience, title, body, published) values
    ('t-public',   'public', 'Zebrafish public page', 'For everyone.', true),
    ('t-lead',     'lead',   'Zebrafish lead page',   'For leads.', true),
    ('t-client',   'client', 'Zebrafish client page', 'For clients. Paying invoices by card.', true),
    ('t-draft',    'public', 'Zebrafish draft page',  'Not ready.', false),
    ('t-draft-cl', 'client', 'Zebrafish client draft', 'Not ready either.', false);
  insert into public.help_articles (slug, language, audience, title, body, published) values
    ('t-public', 'fr', 'public', 'Zebrafish page publique', 'Pour tout le monde.', true);
`;

const slugs = async (q: Query) =>
  (await q("select slug from public.help_articles where slug like 't-%' and language = 'en' order by slug")).map((r) => r.slug);

describe.skipIf(!ADMIN_URL)("help center", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("who reads", () => {
    it("signed-out visitors read published public pages only", async () => {
      expect(await as("anon", "aal1", slugs)).toEqual(["t-public"]);
    });

    it("a lead reads public and lead pages", async () => {
      expect(await as("lead", "aal1", slugs)).toEqual(["t-lead", "t-public"]);
    });

    it("clients read public and client pages", async () => {
      for (const u of ["ownerA", "memberA", "ownerB"] as const) {
        expect(await as(u, "aal1", slugs)).toEqual(["t-client", "t-public"]);
      }
    });

    it("the team reads every published page; drafts only with content.manage", async () => {
      expect(await as("manager1", "aal2", slugs)).toEqual(["t-client", "t-lead", "t-public"]);
      expect(await as("manager2", "aal2", slugs)).toEqual(["t-client", "t-lead", "t-public"]);
      const all = ["t-client", "t-draft", "t-draft-cl", "t-lead", "t-public"];
      expect(await as("admin", "aal2", slugs)).toEqual(all);
      expect(await as("super1", "aal2", slugs)).toEqual(all);
    });

    it("the team sees nothing before two-factor", async () => {
      expect(await as("admin", "aal1", slugs)).toEqual([]);
      expect(await as("manager1", "aal1", slugs)).toEqual([]);
    });
  });

  describe("who writes", () => {
    const add = "insert into public.help_articles (slug, title, body) values ('t-new', 'New', 'Text') returning id";

    it("only content.manage adds a page, after two-factor", async () => {
      expect(await as("admin", "aal2", async (q) => (await q(add)).length)).toBe(1);
      expect(await as("super1", "aal2", async (q) => (await q(add)).length)).toBe(1);
      for (const [u, aal] of [["manager1", "aal2"], ["ownerA", "aal1"], ["lead", "aal1"], ["admin", "aal1"]] as const) {
        expect(await fails(as(u, aal, (q) => q(add))), u).toMatch(/row-level security/);
      }
      expect(await fails(as("anon", "aal1", (q) => q(add)))).toMatch(/permission denied/);
    });

    it("only content.manage edits, publishes and removes", async () => {
      const publish = (q: Query) =>
        q("update public.help_articles set published = true where slug = 't-draft' returning slug");
      expect(await as("admin", "aal2", async (q) => (await publish(q)).length)).toBe(1);
      expect(await as("manager1", "aal2", async (q) => (await publish(q)).length)).toBe(0);
      expect(await as("ownerA", "aal1", async (q) => (await publish(q)).length)).toBe(0);
      const remove = (q: Query) => q("delete from public.help_articles where slug = 't-public' returning slug");
      expect(await as("super1", "aal2", async (q) => (await remove(q)).length)).toBe(2);   // en and fr
      expect(await as("manager1", "aal2", async (q) => (await remove(q)).length)).toBe(0);
      expect(await fails(as("anon", "aal1", remove))).toMatch(/permission denied/);
    });

    it("nobody writes the search index or the times by hand", async () => {
      expect(await fails(as("admin", "aal2", (q) =>
        q("update public.help_articles set updated_at = now() where slug = 't-lead'")))).toMatch(/permission denied/);
      expect(await fails(as("admin", "aal2", (q) =>
        q("update public.help_articles set search = null where slug = 't-lead'")))).toMatch(/permission denied|only be updated to DEFAULT/);
    });

    it("a slug is unique per language and must be plain", async () => {
      const dup = "insert into public.help_articles (slug, title) values ('t-lead', 'Again')";
      expect(await fails(as("admin", "aal2", (q) => q(dup)))).toMatch(/duplicate key/);
      const bad = "insert into public.help_articles (slug, title) values ('Bad Slug!', 'x')";
      expect(await fails(as("admin", "aal2", (q) => q(bad)))).toMatch(/check/);
    });

    it("an edit keeps updated_at current", async () => {
      const row = await as("admin", "aal2", async (q) => {
        await q("update public.help_articles set title = 'Zebrafish lead page 2' where slug = 't-lead'");
        return (await q("select updated_at > created_at as moved from public.help_articles where slug = 't-lead'"))[0];
      }, "update public.help_articles set created_at = now() - interval '1 day' where slug = 't-lead'");
      expect(row.moved).toBe(true);
    });
  });

  describe("search", () => {
    const search = (q: Query, text: string, audiences: string | null = "null", lang = "en") =>
      q(`select slug from public.search_help_articles($1, '${lang}', ${audiences}, 20) where slug like 't-%'`, [text]);
    const found = async (q: Query, text: string, audiences?: string) => (await search(q, text, audiences)).map((r) => r.slug);

    it("returns only what the reader may see", async () => {
      expect(await as("anon", "aal1", (q) => found(q, "zebrafish"))).toEqual(["t-public"]);
      expect((await as("ownerA", "aal1", (q) => found(q, "zebrafish"))).sort()).toEqual(["t-client", "t-public"]);
      expect((await as("lead", "aal1", (q) => found(q, "zebrafish"))).sort()).toEqual(["t-lead", "t-public"]);
    });

    it("never returns drafts, even to content.manage", async () => {
      expect((await as("admin", "aal2", (q) => found(q, "zebrafish"))).sort()).toEqual(["t-client", "t-lead", "t-public"]);
    });

    it("the server filters by audience itself (its key skips the reading rules)", async () => {
      expect((await as("server", "aal1", (q) => found(q, "zebrafish", "array['client','public']"))).sort())
        .toEqual(["t-client", "t-public"]);
    });

    it("any word may match, word forms count, and the best match comes first", async () => {
      // "paid" and "cards" are stemmed like "Paying" and "card" in the page.
      expect(await as("ownerA", "aal1", (q) => found(q, "how do I get paid with cards?"))).toEqual(["t-client"]);
      const rows = await as("server", "aal1", (q) => found(q, "client zebrafish"));
      expect(rows[0]).toBe("t-client");
    });

    it("searches one language at a time", async () => {
      expect(await as("anon", "aal1", async (q) => (await search(q, "zebrafish", "null", "fr")).map((r) => r.slug)))
        .toEqual(["t-public"]);
      expect(await as("anon", "aal1", async (q) => (await search(q, "publique", "null", "en")).length)).toBe(0);
    });

    it("an empty box lists every page; odd input is harmless", async () => {
      expect(await as("anon", "aal1", (q) => found(q, ""))).toEqual(["t-public"]);
      for (const odd of ["'); drop table x; --", "a & b | !c", "::*", "\\", "🙂"]) {
        expect(await fails(as("anon", "aal1", (q) => search(q, odd))), odd).toBe(false);
      }
    });
  });

  describe("starting content", () => {
    it("six published English starter pages, without dollar amounts; two are public", async () => {
      const rows = await as("server", "aal1", (q) =>
        q("select slug, body, starter, published from public.help_articles where starter"));
      expect(rows).toHaveLength(6);
      for (const r of rows) {
        expect(r.published).toBe(true);
        expect(r.body).not.toMatch(/\$\s?\d/);
        expect(r.body).not.toMatch(/GrokBot/i);
      }
      expect(await as("anon", "aal1", async (q) =>
        (await q("select slug from public.help_articles where starter order by slug")).map((r) => r.slug)))
        .toEqual(["how-the-vault-keeps-logins-safe", "turn-on-two-factor"]);
    });

    it("the assistant's instructions version 2 mention the help center; version 1 stays", async () => {
      const rows = await as("super1", "aal2", (q) =>
        q("select version, body from public.ai_prompts where key = 'assistant.instructions' order by version"));
      expect(rows.map((r) => r.version)).toEqual([1, 2]);
      expect(rows[1].body).toContain("help center pages");
      expect(rows[1].body).toContain("[[HANDOFF:");
    });
  });

  describe("audit", () => {
    it("records a change without the page text", async () => {
      const entry = await as("admin", "aal2", async (q) => {
        await q("update public.help_articles set body = 'SECRET-ISH TEXT', published = true where slug = 't-draft'");
        return (await q(`select details::text as d from public.audit_log
                          where target_table = 'help_articles' order by id desc limit 1`))[0];
      });
      expect(entry.d).toContain("published");
      expect(entry.d).not.toContain("SECRET-ISH");
    });
  });
});
