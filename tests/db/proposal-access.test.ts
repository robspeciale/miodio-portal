// Database tests for migration 20261213131000_proposal_access.sql: opening
// a proposal link, the emailed code (10 minutes, 5 tries, 5 codes an hour),
// the 8-hour browser session, the never-edited trail, and that browsers
// can reach none of it.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_proposal_access");
const as = h.as;

const Q = "ee000000-0000-4000-8000-000000000001"; // a sent proposal of client A
const QX = "ee000000-0000-4000-8000-000000000002"; // an expired one
const LINK = "1".repeat(64);
const LINK_X = "2".repeat(64);
const CODE = "3".repeat(64);
const WRONG = "4".repeat(64);
const TOKEN = "5".repeat(64);
const IP = "'192.0.2.7'::inet";

const seed = `
  alter table public.quotes disable trigger quote_guard;
  insert into public.quotes (id, org_id, status, title, signer_name, signer_email, client_legal_name, valid_until, sent_at)
    values ('${Q}', '${ORG.A}', 'sent', 'Proposal', 'Ann Owner', 'ann@example.com', 'A LLC', current_date + 10, now()),
           ('${QX}', '${ORG.A}', 'sent', 'Old', 'Ann Owner', 'ann@example.com', 'A LLC', current_date - 1, now());
  alter table public.quotes enable trigger quote_guard;
  insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
    values ('${Q}', '${ORG.A}', '${LINK}', '{}'::jsonb, '${"6".repeat(64)}'),
           ('${QX}', '${ORG.A}', '${LINK_X}', '{}'::jsonb, '${"6".repeat(64)}');
`;

const newCode = (link = LINK, code = CODE) => `select * from public.proposal_code_new('${link}', '${code}', ${IP}, 'Browser')`;
const check = (code: string, token = TOKEN) =>
  `select public.proposal_code_check('${LINK}', '${code}', '${token}', ${IP}, 'Browser') as r`;
const answer = async (q: Query, sql: string) => (await q(sql))[0].r;

describe.skipIf(!ADMIN_URL)("proposal links and codes", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  it("opening a link records it and returns only what the code page needs", async () => {
    const out = await as("server", "aal1", async (q) => ({
      open: await q(`select * from public.proposal_open('${LINK}', ${IP}, 'Browser')`),
      expired: await q(`select * from public.proposal_open('${LINK_X}', ${IP}, 'Browser')`),
      unknown: await q(`select * from public.proposal_open('${"9".repeat(64)}', ${IP}, 'Browser')`),
      events: await q(`select event, host(ip) as ip from public.proposal_events where quote_id = '${Q}'`),
    }));
    expect(out.open).toHaveLength(1);
    expect(out.open[0]).toMatchObject({ quote_id: Q, signer_email: "ann@example.com" });
    expect(out.expired).toEqual([]);
    expect(out.unknown).toEqual([]);
    expect(out.events).toEqual([{ event: "opened", ip: "192.0.2.7" }]);
  });

  it("the right code opens an 8-hour session once; a used code is gone", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(newCode());
      const ok = await answer(q, check(CODE));
      const session = await q(`select public.proposal_session_quote('${LINK}', '${TOKEN}') as quote`);
      const again = await answer(q, check(CODE, "7".repeat(64)));
      // Only the database owner can read sessions; the server goes through the functions.
      await q("reset role");
      const [{ hours }] = await q(`select round(extract(epoch from expires_at - now()) / 3600) as hours from public.proposal_sessions`);
      return { ok, session, again, hours };
    });
    expect(out.ok).toBe("ok");
    expect(out.session).toEqual([{ quote: Q }]);
    expect(out.again).toBe("expired");
    expect(Number(out.hours)).toBe(8);
  });

  it("a wrong code counts; after 5 tries the code is spent", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(newCode());
      const answers = [];
      for (let i = 0; i < 5; i++) answers.push(await answer(q, check(WRONG)));
      answers.push(await answer(q, check(CODE)));
      return answers;
    });
    expect(out).toEqual(["wrong", "wrong", "wrong", "wrong", "expired", "expired"]);
  });

  it("a code older than 10 minutes no longer works", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(newCode());
      await q("reset role");
      await q(`update public.proposal_codes set expires_at = now() - interval '1 second'`);
      await q("set local role service_role");
      return answer(q, check(CODE));
    });
    expect(out).toBe("expired");
  });

  it("at most 5 codes an hour, and none for an expired proposal", async () => {
    const out = await as("server", "aal1", async (q) => {
      for (let i = 0; i < 5; i++) await q(newCode());
      // Each refusal in its own savepoint, so the transaction keeps going.
      const tryIt = async (sql: string) => {
        await q("savepoint t");
        const err = await fails(q(sql));
        await q("rollback to savepoint t");
        return err;
      };
      return { sixth: await tryIt(newCode()), expired: await tryIt(newCode(LINK_X)) };
    });
    expect(out.sixth).toMatch(/Too many codes/);
    expect(out.expired).toMatch(/not available/);
  });

  it("a session does not open another proposal, and ends when the proposal is withdrawn", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(newCode());
      await answer(q, check(CODE));
      const other = await q(`select public.proposal_session_quote('${LINK_X}', '${TOKEN}') as quote`);
      await q("reset role");
      // Skip the status-move guards (update-time triggers) to void it directly.
      await q(`alter table public.quotes disable trigger quote_guard_update;
               alter table public.quotes disable trigger quote_a_proposal_guard;
               update public.quotes set status = 'void' where id = '${Q}';
               alter table public.quotes enable trigger quote_guard_update;
               alter table public.quotes enable trigger quote_a_proposal_guard;`);
      await q("set local role service_role");
      const voided = await q(`select public.proposal_session_quote('${LINK}', '${TOKEN}') as quote`);
      return { other, voided };
    });
    expect(out.other).toEqual([{ quote: null }]);
    expect(out.voided).toEqual([{ quote: null }]);
  });

  it("the trail is never edited", async () => {
    const err = await as("server", "aal1", async (q) => {
      await q(`select * from public.proposal_open('${LINK}', ${IP}, 'Browser')`);
      await q("reset role");
      return fails(q("update public.proposal_events set event = 'code_verified'"));
    });
    expect(err).toMatch(/never edited/);
  });

  it("browsers reach none of it", async () => {
    for (const user of ["anon", "ownerA", "super1"] as const) {
      // Each try in its own savepoint, so one refusal does not end the transaction.
      const tryIt = async (q: Query, sql: string) => {
        await q("savepoint t");
        const err = await fails(q(sql));
        await q("rollback to savepoint t");
        return err;
      };
      const out = await as(user, "aal2", async (q) => ({
        fn: await tryIt(q, newCode()),
        codes: await tryIt(q, "select * from public.proposal_codes"),
        events: await tryIt(q, "select * from public.proposal_events"),
      }));
      expect(out.fn).toMatch(/permission denied/);
      expect(out.codes).toMatch(/permission denied/);
      expect(out.events).toMatch(/permission denied/);
    }
  });
});
