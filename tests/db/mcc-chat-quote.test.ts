// Database tests for migration 20261221120000_mcc_chat_quote.sql: the
// automatic MCC draft from a website chat (MCC bots part 3). Only the server
// may call it; it makes one AI draft per chat with the plan's line (catalog
// price) and the bots, every one suggested; a second call makes nothing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails } from "./harness";

const h = createHarness("portal_test_mcc_chat_quote");
const as = h.as;
const SESSION = "5e550000-0000-4000-8000-000000000001";
const LONE = "5e550000-0000-4000-8000-000000000002";
const setup = `
  insert into public.intake_sessions (id, org_id) values ('${SESSION}', '${ORG.L}');
  insert into public.intake_sessions (id) values ('${LONE}');
  insert into public.standard_bots (id, name, description) values ('5e550000-0000-4000-8000-0000000000b1', 'Lead Responder', 'Answers leads');`;
const call = (offer: string, bots: unknown[], session = SESSION) =>
  `select public.mcc_chat_quote_draft('${session}', '${offer}', '{"purpose":"Save time","scope":""}'::jsonb, '${JSON.stringify(bots)}'::jsonb) as id`;
const BOTS = [
  { name: "Lead Responder", description: "Answers leads", standard_bot_id: "5e550000-0000-4000-8000-0000000000b1" },
  { name: "Invoice Chaser", description: "Sends reminders", standard_bot_id: null },
];

describe.skipIf(!ADMIN_URL)("mcc chat quote", () => {
  beforeAll(() => h.setup(), 120_000);
  afterAll(() => h.teardown());

  it("makes one AI draft per chat, with the catalog price and suggested bots", async () => {
    const out = await as("server", "aal1", async (q) => {
      const [{ id }] = await q(call("mcc_full", BOTS));
      const [quote] = await q(`select status, source, title, purpose, scope, intake_session_id, total_cents > 0 as priced
                                 from public.quotes where id = '${id}'`);
      const bots = await q(`select name, source, approved, standard_bot_id is not null as linked
                              from public.quote_bots where quote_id = '${id}' order by position`);
      const [again] = await q(call("mcc_full", BOTS));
      const [n] = await q(`select count(*)::int as n from public.quotes where intake_session_id = '${SESSION}'`);
      return { quote, bots, again: again.id, n: n.n };
    }, setup);
    expect(out.quote).toMatchObject({ status: "ai_draft", source: "ai", purpose: "Save time", scope: null, intake_session_id: SESSION, priced: true });
    expect(out.bots).toEqual([
      { name: "Lead Responder", source: "suggested", approved: false, linked: true },
      { name: "Invoice Chaser", source: "suggested", approved: false, linked: false },
    ]);
    expect(out.again).toBeNull();
    expect(out.n).toBe(1);
  });

  it("keeps Starter within 5 bots and refuses bad input", async () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ name: `Bot ${i}`, description: "Work", standard_bot_id: null }));
    expect(await as("server", "aal1", (q) => fails(q(call("mcc_starter", six))), setup)).toMatch(/at most 5 bots/);
    expect(await as("server", "aal1", (q) => fails(q(call("ai_fibers", []))), setup)).toMatch(/Not an MCC plan/);
    expect(await as("server", "aal1", (q) => fails(q(call("mcc_full", [], LONE))), setup)).toMatch(/no company/);
    expect(await as("server", "aal1", (q) => fails(q(call("mcc_full", [{ name: "X", description: "Y", unit_price_cents: 5 }]))), setup))
      .toMatch(/Bad bot list/);
  });

  it("only the server may call it", async () => {
    expect(await as("admin", "aal2", (q) => fails(q(call("mcc_full", []))), setup)).toMatch(/permission denied/);
    expect(await as("anon", "aal1", (q) => fails(q(call("mcc_full", []))), setup)).toMatch(/permission denied/);
  });
});
