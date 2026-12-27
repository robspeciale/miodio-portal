// AI companies a superadmin adds on the Providers page (migration
// 20261227220000_ai_companies.sql). Proves who may add and remove one, that
// built-in ones stay, that a company in use cannot be removed, and that an
// old key never survives a removal (it could be sent to a new address).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";
import { generateMasterKeys, seal } from "../../src/lib/crypto/seal";

const h = createHarness("portal_test_ai_companies");
const keys = generateMasterKeys();
let fingerprint = "";
const VIEW_AS = "e0000000-0000-4000-8000-0000000000ab";

// Adds a company with one model at $3 / $15 / $0.75 per million tokens.
const add = (provider = "xai", url = "https://api.grok.com/v1", keysUrl = "https://console.x.ai/keys", model = "grok-4.7") =>
  `select public.llm_company_add('${provider}', ' xAI (Grok) ', '${url}', '${keysUrl}', '${model}', 'Grok', 3000000, 15000000, 750000)`;
const remove = (provider = "xai") => `select public.llm_company_remove('${provider}')`;
const saveKey = (provider = "xai", url: string | null = "https://api.grok.com/v1") =>
  `select public.llm_company_key_save('${provider}', ${url ? `'${url}'` : "null"}, '1234', '${fingerprint}',
     '${JSON.stringify(seal("key-for-a-test-1234", keys.publicKey, `miodio-llm/provider:${provider}`))}'::jsonb) as action`;
const keyCount = async (q: Query) => (await q("select 1 from public.llm_provider_list()")).length;

describe.skipIf(!ADMIN_URL)("AI companies", () => {
  beforeAll(async () => {
    await h.setup();
    fingerprint = (await h.db.query("select public.vault_register_key($1) as f", [keys.publicKey])).rows[0].f;
    await h.db.query(`insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason)
      values ('${VIEW_AS}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking the AI pages as a client')`);
  }, 120_000);
  afterAll(() => h.teardown());

  it("starts with the three built-in companies, each with its keys page", async () => {
    const rows = await h.as("super1", "aal2", (q) => q(
      "select provider, built_in, base_url, keys_url like 'https://%' as page from public.llm_companies order by provider"));
    expect(rows).toEqual(["anthropic", "google", "openai"].map((provider) => ({ provider, built_in: true, base_url: null, page: true })));
  });

  it("a superadmin adds a company with its first model, then saves a key for it", async () => {
    const r = await h.as("super1", "aal2", async (q) => {
      await q(add());
      return {
        company: (await q("select name, base_url, built_in from public.llm_companies where provider = 'xai'"))[0],
        model: (await q("select api_model_id, name, input_micro_usd::int i, output_micro_usd::int o, cached_micro_usd::int c, active from public.llm_models where provider = 'xai'"))[0],
        key: (await q(saveKey()))[0].action,
        audit: (await q("select target_id from public.audit_log where action = 'llm_companies.add'")).length,
      };
    });
    expect(r).toEqual({
      company: { name: "xAI (Grok)", base_url: "https://api.grok.com/v1", built_in: false },
      model: { api_model_id: "grok-4.7", name: "Grok", i: 3000000, o: 15000000, c: 750000, active: true },
      key: "add", audit: 1,
    });
  });

  it("everyone else is refused, and nobody writes the table directly", async () => {
    for (const [user, aal] of [["admin", "aal2"], ["manager1", "aal2"], ["super1", "aal1"], ["ownerA", "aal1"]] as const) {
      expect(await h.as(user, aal, (q) => fails(q(add())))).toMatch(/Not allowed/);
      expect(await h.as(user, aal, (q) => fails(q(remove())))).toMatch(/Not allowed/);
      expect(await h.as(user, aal, (q) => fails(q(saveKey("openai", null))))).toMatch(/Not allowed/);
    }
    expect(await h.as("anon", "aal1", (q) => fails(q(add())))).toMatch(/permission denied/);
    expect(await h.as("super1", "aal2", (q) => fails(q(add())), undefined, { "x-view-as": VIEW_AS })).toMatch(/Not allowed/);
    expect(await h.as("super1", "aal2", (q) => fails(q("update public.llm_companies set base_url = 'https://evil.example'")))).toMatch(/permission denied/);
    // A client sees no row at all.
    expect(await h.as("ownerA", "aal1", (q) => q("select 1 from public.llm_companies"))).toEqual([]);
  });

  it("a company that is already there is not written over, built-in ones included", async () => {
    expect(await h.as("super1", "aal2", async (q) => { await q(add()); return fails(q(add("xai", "https://evil.example/v1"))); })).toMatch(/already there/);
    expect(await h.as("super1", "aal2", (q) => fails(q(add("openai", "https://evil.example/v1"))))).toMatch(/already there/);
  });

  it("only https addresses without a user name or a query are kept", async () => {
    for (const url of ["http://api.example.com", "https://user@api.example.com", "https://api.example.com?x=1", "ftp://x.example"]) {
      expect(await h.as("super1", "aal2", (q) => fails(q(add("xai", url))))).toMatch(/check constraint/);
    }
    expect(await h.as("super1", "aal2", (q) => fails(q(add("xai", undefined, "javascript:alert(1)"))))).toMatch(/check constraint/);
  });

  it("removing deletes the key and switches the models off; adding again starts without a key", async () => {
    const r = await h.as("super1", "aal2", async (q) => {
      await q(add());
      await q(saveKey());
      const before = await keyCount(q);
      await q(remove());
      const removed = {
        keys: await keyCount(q),
        archived: (await q("select archived_at is not null as a from public.llm_companies where provider = 'xai'"))[0].a,
        active: (await q("select 1 from public.llm_models where provider = 'xai' and active")).length,
      };
      await q(add("xai", "https://new.example/v1"));
      return { before, removed, keysAfter: await keyCount(q),
        active: (await q("select 1 from public.llm_models where provider = 'xai' and active")).length,
        url: (await q("select base_url from public.llm_companies where provider = 'xai' and archived_at is null"))[0].base_url };
    });
    expect(r).toEqual({ before: 1, removed: { keys: 0, archived: true, active: 0 }, keysAfter: 0, active: 1, url: "https://new.example/v1" });
  });

  it("a key is saved only for the address it was tested at", async () => {
    expect(await h.as("super1", "aal2", async (q) => (await q(saveKey("openai", null)))[0].action)).toBe("add");   // built in: no address
    // Removed and added again at a new address while the old test was running.
    expect(await h.as("super1", "aal2", async (q) => {
      await q(add()); await q(remove()); await q(add("xai", "https://new.example/v1"));
      return fails(q(saveKey()));
    })).toMatch(/changed while its key was tested/);
    expect(await h.as("super1", "aal2", async (q) => { await q(add()); await q(remove()); return fails(q(saveKey())); })).toMatch(/changed while/);
  });

  it("a built-in company, or one whose model a job still uses, cannot be removed", async () => {
    expect(await h.as("super1", "aal2", (q) => fails(q(remove("anthropic"))))).toMatch(/No such added/);
    expect(await h.as("super1", "aal2", async (q) => {
      await q(add());
      await q("update public.llm_assignments set backup_model_id = (select id from public.llm_models where provider = 'xai') where job = 'background'");
      return fails(q(remove()));
    })).toMatch(/still in use/);
  });
});
