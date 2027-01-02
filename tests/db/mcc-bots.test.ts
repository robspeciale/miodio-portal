// Database tests for migration 20261215150000_mcc_bots.sql: the standard bot
// list (settings.manage writes, staff read), bots on a quote (the MCC Starter
// limit of 5, suggested bots wait for a person, the lock once approved), and
// the Deliverables text rewritten from the approved bots.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_mcc_bots");
const as = h.as;

// A draft quote of client A with one line of the given offer.
async function draft(q: Query, offer = "mcc_starter"): Promise<string> {
  const [row] = await q(`insert into public.quotes (org_id, title) values ('${ORG.A}', 'MCC') returning id`);
  await q(`insert into public.quote_items (org_id, quote_id, offer_id)
           select '${ORG.A}', '${row.id}', id from public.offers where key = '${offer}'`);
  return row.id as string;
}
// Adds a bot to a quote.
const bot = (q: Query, quote: string, name: string, source = "custom", position = 0) =>
  q(`insert into public.quote_bots (org_id, quote_id, name, description, source, position)
     values ('${ORG.A}', '${quote}', '${name}', 'Does ${name} work', '${source}', ${position}) returning id, approved`);
async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

describe.skipIf(!ADMIN_URL)("mcc bots", () => {
  beforeAll(() => h.setup(), 120_000);
  afterAll(() => h.teardown());

  it("admins keep the standard list; managers read it; clients see nothing", async () => {
    const added = await as("admin", "aal2", (q) =>
      q(`insert into public.standard_bots (name, description) values ('  Inbox Bot ', 'Sorts email') returning name`));
    expect(added).toEqual([{ name: "Inbox Bot" }]);
    const managerAdds = await as("manager1", "aal2", (q) =>
      fails(q(`insert into public.standard_bots (name, description) values ('X', 'Y')`)));
    expect(managerAdds).toMatch(/row-level security/);
    const setup = `insert into public.standard_bots (name, description) values ('Inbox Bot', 'Sorts email')`;
    expect(await as("manager1", "aal2", (q) => q("select name from public.standard_bots"), setup)).toHaveLength(13); // with the 12 we start with
    expect(await as("ownerA", "aal1", (q) => q("select name from public.standard_bots"), setup)).toHaveLength(0);
    // Same name twice (ignoring capitals and spaces) is refused.
    const twice = await as("admin", "aal2", (q) =>
      fails(q(`insert into public.standard_bots (name, description) values ('inbox bot', 'Again')`)), setup);
    expect(twice).toMatch(/duplicate/);
  });

  it("a long Full list fits in the Deliverables", async () => {
    const n = await as("manager1", "aal2", async (q) => {
      const id = await draft(q, "mcc_full");
      for (let i = 1; i <= 25; i++) {
        await q(`insert into public.quote_bots (org_id, quote_id, name, description)
                 values ('${ORG.A}', '${id}', '${"N".repeat(117)}${i}', '${"d".repeat(1000)}')`);
      }
      const [row] = await q(`select length(deliverables) as n from public.quotes where id = '${id}'`);
      return row.n as number;
    });
    expect(n).toBeGreaterThan(20000);
  });

  it("MCC Starter takes at most 5 bots; Full takes more", async () => {
    const out = await as("manager1", "aal2", async (q) => {
      const starter = await draft(q);
      for (let i = 1; i <= 5; i++) await bot(q, starter, `Bot ${i}`);
      const sixth = await refused(q, `insert into public.quote_bots (org_id, quote_id, name, description)
        values ('${ORG.A}', '${starter}', 'Bot 6', 'One too many')`);
      const full = await draft(q, "mcc_full");
      for (let i = 1; i <= 8; i++) await bot(q, full, `Bot ${i}`);
      const [n] = await q(`select count(*)::int as n from public.quote_bots where quote_id = '${full}'`);
      return { sixth, n: n.n };
    });
    expect(out.sixth).toMatch(/at most 5 bots/);
    expect(out.n).toBe(8);
  });

  it("writes the Deliverables from the approved bots, in order", async () => {
    const out = await as("manager1", "aal2", async (q) => {
      const id = await draft(q, "mcc_full");
      await bot(q, id, "Second", "custom", 2);
      await bot(q, id, "First", "standard", 1);
      const [s] = await bot(q, id, "Maybe", "suggested", 3);
      const [before] = await q(`select deliverables from public.quotes where id = '${id}'`);
      await q(`update public.quote_bots set approved = true where id = '${s.id}'`);
      const [after] = await q(`select deliverables from public.quotes where id = '${id}'`);
      await q(`delete from public.quote_bots where quote_id = '${id}'`);
      const [empty] = await q(`select deliverables from public.quotes where id = '${id}'`);
      return { suggestedApproved: s.approved, before: before.deliverables, after: after.deliverables, empty: empty.deliverables };
    });
    // A suggested bot starts unapproved and is left out until approved.
    expect(out.suggestedApproved).toBe(false);
    expect(out.before).toBe("First: Does First work\nSecond: Does Second work");
    expect(out.after).toBe("First: Does First work\nSecond: Does Second work\nMaybe: Does Maybe work");
    expect(out.empty).toBeNull();
  });

  it("refuses approval while a suggested bot waits, or with too many bots on Starter", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const id = await draft(q, "mcc_full");
      await bot(q, id, "Maybe", "suggested");
      const waiting = await refused(q, `update public.quotes set status = 'approved' where id = '${id}'`);
      // Six bots on Full, then a Starter line is added: approval refuses.
      const mixed = await draft(q, "mcc_full");
      for (let i = 1; i <= 6; i++) await bot(q, mixed, `Bot ${i}`);
      await q(`insert into public.quote_items (org_id, quote_id, offer_id)
               select '${ORG.A}', '${mixed}', id from public.offers where key = 'mcc_starter'`);
      const tooMany = await refused(q, `update public.quotes set status = 'approved' where id = '${mixed}'`);
      return { waiting, tooMany };
    });
    expect(out.waiting).toMatch(/suggested bot/);
    expect(out.tooMany).toMatch(/at most 5 bots/);
  });

  it("locks bots once approved, and clients cannot add any", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const id = await draft(q);
      await bot(q, id, "Inbox");
      await q(`update public.quotes set status = 'approved' where id = '${id}'`);
      return refused(q, `update public.quote_bots set name = 'Changed' where quote_id = '${id}'`);
    });
    expect(out).toMatch(/locked/);
    // A standard bot copied onto an approved quote can still be deleted (the quote keeps its copy).
    const del = await as("admin", "aal2", async (q) => {
      const [s] = await q(`insert into public.standard_bots (name, description) values ('Inbox', 'Sorts email') returning id`);
      const id = await draft(q);
      await q(`insert into public.quote_bots (org_id, quote_id, standard_bot_id, name, description, source)
               values ('${ORG.A}', '${id}', '${s.id}', 'Inbox', 'Sorts email', 'standard')`);
      await q(`update public.quotes set status = 'approved' where id = '${id}'`);
      await q(`delete from public.standard_bots where id = '${s.id}'`);
      return q(`select name, standard_bot_id from public.quote_bots where quote_id = '${id}'`);
    });
    expect(del).toEqual([{ name: "Inbox", standard_bot_id: null }]);
    const client = await as("ownerA", "aal1", async (q) => {
      const [quote] = await q(`select id from public.quotes limit 1`);
      return quote ? fails(bot(q, quote.id as string, "Mine")) : "none";
    });
    expect(client).not.toBe(false);
  });

  it("has editable instructions for drafting bots from notes (part 2)", async () => {
    const [row] = await as("super1", "aal2", (q) => q(`select count(*)::int as n from public.ai_prompts where key = 'mcc.bot_proposal'`));
    expect(row.n).toBe(1);
    const v = await as("super1", "aal2", (q) => q(`select public.intake_prompt_save('mcc.bot_proposal', 'New rules') as v`));
    expect(v).toEqual([{ v: 2 }]);
    // The translation instructions can now be saved too.
    const [tr] = await as("super1", "aal2", (q) => q(`select public.intake_prompt_save('translation.instructions', 'x') as v`));
    expect(tr.v).toBeGreaterThan(1);
    expect(await as("admin", "aal2", (q) => fails(q(`select public.intake_prompt_save('mcc.bot_proposal', 'x')`)))).toMatch(/Not allowed/);
  });
});
