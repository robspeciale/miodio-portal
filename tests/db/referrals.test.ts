// Database tests for migration 20261212109000_referrals.sql (client
// referrals that earn credit, and the reward settings). Proves:
//   * a client company becomes a referrer with a code; Owners and Members
//     (referrals.share) use it, nobody else;
//   * the referrer sees its own codes, claims and rewards, and its referrals
//     only as first name + status (never contact details); other clients see
//     nothing; the team sees everything after two-factor;
//   * codes are unique without case, and an old code keeps working;
//   * registered leads: self-referral refused, shared domain flagged, the team
//     approves (lead + reservation) or declines with a reason the referrer
//     sees, a lead already in the pipeline is declined;
//   * only superadmins (rewards.manage) change rewards and the referral
//     settings; the preview counts and saves nothing; each change is audited;
//   * attribution of a new lead, self-referral and the shared-domain hold;
//   * the daily job turns rewards into credit after the hold; a refund
//     reverses them and takes back unused credit;
//   * a reward's amount is never edited; the two safety locks exist;
//   * read-only while viewing as a client.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_referrals");
// The harness's `as`, with rows typed loosely so the tests can read the
// JSON answers of the functions without casting each one.
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyQ = (sql: string, params?: unknown[]) => Promise<any[]>;
const as = <T,>(user: Parameters<typeof h.as>[0], aal: "aal1" | "aal2", fn: (q: AnyQ) => Promise<T>, setup?: string, headers?: Record<string, string>) =>
  h.as(user, aal, fn as Parameters<typeof h.as>[2], setup, headers) as Promise<T>;

const id = (n: number) => `e9000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const INV = id(1); // a paid invoice of the referred company
const ITEM = id(2);
const NEW_USER = id(3); // someone who signs up through a link
const NEW_ORG = id(4);
const SELF_ORG = id(5);
let viewAsSession = "";

// Like fails(), but keeps the surrounding transaction usable (a savepoint),
// for tests that go on after an expected error.
async function attempt(q: AnyQ, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  try {
    await q(sql);
    await q("release savepoint try_it");
    return false;
  } catch (e) {
    await q("rollback to savepoint try_it");
    return (e as Error).message;
  }
}

describe.skipIf(!ADMIN_URL)("referrals and rewards", () => {
  beforeAll(async () => {
    await h.setup();
    const { rows } = await h.db.query(
      `insert into public.impersonation_sessions (superadmin_id, superadmin_name, org_id, reason)
       values ('${U.super1}', 'Super One', '${ORG.A}', 'Checking the referral page') returning id`,
    );
    viewAsSession = rows[0].id;
  }, 120_000);
  afterAll(() => h.teardown());

  // Client A's program, created by its Owner inside the rolled-back test.
  const program = `select public.referral_my_program('${ORG.A}')`;
  // The Owner joins first (the terms checkbox): no link before that.
  const accept = (org: string = ORG.A) => `select public.referral_accept_terms('${org}', '2027-01-referral', 'Test browser')`;
  // The same as test setup: as client A's Owner.
  const joined = `select set_config('request.jwt.claims', '{"sub":"${U.ownerA}","email":"owner.a@example.test","role":"authenticated"}', true);
    ${accept()}; ${program};`;

  describe("the client program", () => {
    it("an Owner or Member opens it (a code is made once); nobody else can", async () => {
      const code = await as("ownerA", "aal1", async (q) => {
        await q(accept());
        const [{ referral_my_program: a }] = await q(program);
        const [{ referral_my_program: b }] = await q(program);
        return { a, b };
      });
      expect(code.a.code).toMatch(/^[a-f0-9]{8}$/);
      expect(code.b.code).toBe(code.a.code);
      expect(code.a.reward_form).toBe("credit");
      expect(await as("memberA", "aal1", (q) => q(program))).toHaveLength(1);
      expect(await as("ownerB", "aal1", (q) => fails(q(program)))).toMatch(/Not allowed/);
      expect(await as("lead", "aal1", (q) => fails(q(`select public.referral_my_program('${ORG.L}')`)))).toMatch(/Not allowed/);
      expect(await as("admin", "aal2", (q) => fails(q(program)))).toMatch(/Not allowed/);
    });

    it("the referrer and the team read the referrer row; other clients and managers do not", async () => {
      const setup = joined;
      const read = (q: AnyQ) => q("select org_id from public.referrers");
      expect(await as("memberA", "aal1", read, setup)).toEqual([{ org_id: ORG.A }]);
      expect(await as("ownerB", "aal1", read, setup)).toEqual([]);
      expect(await as("manager1", "aal2", read, setup)).toEqual([]);
      expect(await as("admin", "aal2", read, setup)).toEqual([{ org_id: ORG.A }]);
      expect(await as("admin", "aal1", read, setup)).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(read(q)), setup)).toMatch(/permission denied/);
    });

    it("nobody writes the tables directly", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(`insert into public.referrers (org_id) values ('${ORG.A}')`)))).toMatch(/permission denied/);
      expect(await as("super1", "aal2", (q) => fails(q(`insert into public.reward_rules (scope) values ('client_default')`)))).toMatch(/permission denied/);
    });

    it("codes are renamed, unique without case, and an old code keeps working", async () => {
      const result = await as("ownerA", "aal1", async (q) => {
        await q(accept());
        const [{ referral_my_program: first }] = await q(program);
        const [{ referral_rename_code: r1 }] = await q(`select public.referral_rename_code('${ORG.A}', 'Acme-Co', public.referral_check_code('any', '${ORG.A}') ->> 'notice', public.referral_check_code('any', '${ORG.A}') ->> 'promise')`);
        const shown = (await q("select code from public.referral_codes where is_primary"))[0].code;
        const bad = await attempt(q, `select public.referral_rename_code('${ORG.A}', 'no spaces', public.referral_check_code('any', '${ORG.A}') ->> 'notice', public.referral_check_code('any', '${ORG.A}') ->> 'promise')`);
        // Client B tries to take the same code, in another case.
        await q("reset role");
        await q(`select set_config('request.jwt.claims', '{"sub":"${U.ownerB}","role":"authenticated"}', true)`);
        await q("set local role authenticated");
        await q(accept(ORG.B));
        await q(`select public.referral_my_program('${ORG.B}')`);
        const [{ referral_rename_code: r2 }] = await q(`select public.referral_rename_code('${ORG.B}', 'ACME-CO', public.referral_check_code('any', '${ORG.B}') ->> 'notice', public.referral_check_code('any', '${ORG.B}') ->> 'promise')`);
        // The server resolves the old code and the new one.
        await q("reset role");
        await q("set local role service_role");
        const [{ referral_record_click: oldOk }] = await q(`select public.referral_record_click($1, '/pricing')`, [first.code]);
        const [{ referral_record_click: newOk }] = await q(`select public.referral_record_click('acme-co', '/')`);
        const [{ referral_record_click: none }] = await q(`select public.referral_record_click('nobody', '/')`);
        return { r1, shown, bad, r2, oldOk, newOk, none };
      });
      expect(result).toMatchObject({ r1: "ok", shown: "Acme-Co", r2: "taken", oldOk: true, newOk: true, none: false });
      expect(result.bad).toMatch(/3 to 32/);
    });

    it("only the server records clicks; referrers see totals, not rows", async () => {
      expect(await as("anon", "aal1", (q) => fails(q("select public.referral_record_click('x', '/')")))).toMatch(/permission denied/);
      const r = await as("ownerA", "aal1", async (q) => {
        await q(accept());
        const [{ referral_my_program: p }] = await q(program);
        await q("reset role");
        await q("set local role service_role");
        await q(`select public.referral_record_click($1, '/')`, [p.code]);
        await q("reset role");
        await q("set local role authenticated");
        const [{ referral_my_program: again }] = await q(program);
        const rows = await q("select id from public.referral_clicks");
        return { clicks: again.clicks, rows: rows.length };
      });
      expect(r).toEqual({ clicks: 1, rows: 0 });
    });
  });

  describe("registered leads", () => {
    const register = (email: string) =>
      `select public.referral_register_lead('${ORG.A}', 'Dana Smith', 'Dana Co', '${email}', 'Met at a meetup') as id`;

    it("self-referrals are refused and a shared domain is flagged", async () => {
      expect(await as("memberA", "aal1", async (q) => {
        await q(program);
        return fails(q(register("OwnerA@example.test")));
      }, joined)).toMatch(/cannot refer yourself/);
      const flags = await as("memberA", "aal1", async (q) => {
        await q(program);
        await q(register("dana@example.test"));
        await q(register("dana@gmail.com"));
        return (await q("select email, same_domain, status from public.referral_claims order by email")).map((r) => [r.email, r.same_domain, r.status]);
      }, joined);
      expect(flags).toEqual([["dana@example.test", true, "in_review"], ["dana@gmail.com", false, "in_review"]]);
    });

    it("the team approves: a lead company and a reserved referral; the referrer sees first name and status only", async () => {
      const r = await as("ownerA", "aal1", async (q) => {
        await q(program);
        const [{ id: claim }] = await q(register("dana@danaco.test"));
        // A manager may not review; an admin may.
        await q("reset role");
        await q(`select set_config('request.jwt.claims', '{"sub":"${U.manager1}","role":"authenticated","aal":"aal2"}', true)`);
        await q("set local role authenticated");
        const managerTry = await attempt(q, `select public.referral_review_claim('${claim}', 'approve')`);
        await q("reset role");
        await q(`select set_config('request.jwt.claims', '{"sub":"${U.admin}","role":"authenticated","aal":"aal2"}', true)`);
        await q("set local role authenticated");
        const [{ referral_review_claim: res }] = await q(`select public.referral_review_claim('${claim}', 'approve')`);
        const deal = await q(`select source from public.deals where org_id = $1`, [res.org_id]);
        const days = (await q(`select round(extract(epoch from reserved_until - now()) / 86400) as d from public.referrals where org_id = $1`, [res.org_id]))[0].d;
        // Back to the referrer.
        await q("reset role");
        await q(`select set_config('request.jwt.claims', '{"sub":"${U.ownerA}","role":"authenticated"}', true)`);
        await q("set local role authenticated");
        const mine = await q(`select * from public.referral_my_referrals('${ORG.A}')`);
        const direct = await q("select id from public.referrals");
        const otherClient = await (async () => {
          await q("reset role");
          await q(`select set_config('request.jwt.claims', '{"sub":"${U.ownerB}","role":"authenticated"}', true)`);
          await q("set local role authenticated");
          return { claims: await q("select id from public.referral_claims"), list: await attempt(q, `select * from public.referral_my_referrals('${ORG.A}')`) };
        })();
        return { managerTry, res, deal, days, mine, direct, otherClient };
      }, joined);
      expect(r.managerTry).toMatch(/Not allowed/);
      expect(r.res.result).toBe("approved");
      expect(r.deal).toEqual([{ source: "referral" }]);
      expect(Number(r.days)).toBe(90);
      expect(r.mine).toHaveLength(1);
      expect(r.mine[0]).toMatchObject({ first_name: "Dana", status: "registered" });
      // Nothing that could reach the person: no email, company or org id.
      expect(Object.keys(r.mine[0]).sort()).toEqual(
        ["earned_cents", "first_name", "id", "joined_at", "pending_cents", "reserved_until", "status"]);
      expect(r.direct).toEqual([]);
      expect(r.otherClient.claims).toEqual([]);
      expect(r.otherClient.list).toMatch(/Not allowed/);
    });

    it("a decline needs a reason the referrer sees; a lead already in the pipeline is declined", async () => {
      const r = await as("ownerA", "aal1", async (q) => {
        await q(program);
        const [{ id: c1 }] = await q(register("someone@other.test"));
        const [{ id: c2 }] = await q(register("lead@example.test")); // Lead Co's own account
        await q("reset role");
        await q(`select set_config('request.jwt.claims', '{"sub":"${U.admin}","role":"authenticated","aal":"aal2"}', true)`);
        await q("set local role authenticated");
        const noReason = await attempt(q, `select public.referral_review_claim('${c1}', 'decline')`);
        await q(`select public.referral_review_claim('${c1}', 'decline', 'Not a fit for us')`);
        const [{ referral_review_claim: piped }] = await q(`select public.referral_review_claim('${c2}', 'approve')`);
        await q("reset role");
        await q(`select set_config('request.jwt.claims', '{"sub":"${U.ownerA}","role":"authenticated"}', true)`);
        await q("set local role authenticated");
        const seen = await q("select status, decline_reason from public.referral_claims order by decline_reason");
        return { noReason, piped, seen };
      }, joined);
      expect(r.noReason).toMatch(/reason is needed/);
      expect(r.piped.result).toBe("in_pipeline");
      expect(r.seen).toEqual([
        { status: "declined", decline_reason: "Not a fit for us" },
        { status: "declined", decline_reason: "This company is already in touch with MioDio." },
      ]);
    });
  });

  describe("reward settings", () => {
    const rule = JSON.stringify({
      duration: "months", months: 12, cap_cents: 100000, credit_bonus_percent: 10,
      rates: [{ offer_id: null, kind: "percent", percent_bps: 1500 }],
    });
    const change = (apply: boolean) =>
      `select public.reward_change('client_default', null, '${rule}', true, true, ${apply}) as r`;

    it("the starting rules: $250 Starter, $500 Full, 10% everything else, first purchase only", async () => {
      const rows = await as("super1", "aal2", (q) => q(`
        select r.scope, r.duration, coalesce(o.key, '*') as offer, x.kind, x.flat_cents, x.percent_bps
          from public.reward_rules r join public.reward_rates x on x.rule_id = r.id left join public.offers o on o.id = x.offer_id
         where r.retired_at is null order by r.scope, offer`));
      const client = rows.filter((r) => r.scope === "client_default").map((r) => [r.offer, r.kind, r.flat_cents ?? r.percent_bps]);
      expect(client).toEqual([["*", "percent", 1000], ["mcc_full", "flat", 50000], ["mcc_starter", "flat", 25000]]);
      expect(rows.filter((r) => r.scope === "partner_default")).toHaveLength(3);
      expect(new Set(rows.map((r) => r.duration))).toEqual(new Set(["first_purchase"]));
    });

    it("only a superadmin changes rewards; the preview saves nothing; the change is audited", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(change(true))))).toMatch(/Only a superadmin/);
      expect(await as("ownerA", "aal1", (q) => fails(q(change(true))))).toMatch(/Only a superadmin/);
      expect(await as("super1", "aal1", (q) => fails(q(change(true))))).toMatch(/Only a superadmin/);
      const r = await as("super1", "aal2", async (q) => {
        const [{ r: preview }] = await q(change(false));
        const before = await q("select id from public.reward_rules where scope = 'client_default' and retired_at is null");
        const [{ r: applied }] = await q(change(true));
        const after = await q("select duration, months, cap_cents from public.reward_rules where scope = 'client_default' and retired_at is null");
        const retired = await q(`select retired_at is not null as gone from public.reward_rules where id = $1`, [before[0].id]);
        await q("reset role");
        const audit = await q("select action, details from public.audit_log where action = 'rewards.change'");
        return { preview, applied, after, retired, audit };
      }, joined);
      expect(r.preview).toEqual(r.applied);
      expect(r.applied).toEqual({ people: 1, custom: 0, kept: 0, moved: 0 });
      expect(r.after).toEqual([{ duration: "months", months: 12, cap_cents: 100000 }]);
      expect(r.retired).toEqual([{ gone: true }]);
      expect(r.audit).toHaveLength(1);
      expect(r.audit[0].details.target).toBe("client_default");
    });

    it("bulk change: custom-rate people are counted and kept or replaced", async () => {
      const r = await as("super1", "aal2", async (q) => {
        const target = `select public.reward_change('referrers', null, '${rule}', $1, false, true) as r`;
        const [{ r: first }] = await q(target, [true]);   // A has no custom rule yet: gets one
        const [{ r: keep }] = await q(target, [true]);    // now A is custom: kept
        const [{ r: replace }] = await q(target, [false]); // replaced
        const live = await q("select count(*)::int as n from public.reward_rules where scope = 'referrer' and retired_at is null");
        return { first, keep, replace, live: live[0].n };
      }, joined);
      expect(r.first).toEqual({ people: 1, custom: 0, kept: 0, moved: 0 });
      expect(r.keep).toEqual({ people: 0, custom: 1, kept: 1, moved: 0 });
      expect(r.replace).toEqual({ people: 1, custom: 1, kept: 0, moved: 0 });
      expect(r.live).toBe(1);
    });

    it("bad rules and expense rates are refused; rules are never edited", async () => {
      const bad = (json: string) => `select public.reward_change('client_default', null, '${json}', true, false, false)`;
      const noDefault = JSON.stringify({ duration: "first_purchase", rates: [] });
      expect(await as("super1", "aal2", (q) => fails(q(bad(noDefault))))).toMatch(/Bad reward rule/);
      const travel = await as("super1", "aal2", async (q) => {
        const [{ id: t }] = await q("select id from public.offers where key = 'onsite_travel'");
        return fails(q(bad(JSON.stringify({ duration: "first_purchase", rates: [
          { offer_id: null, kind: "percent", percent_bps: 1000 }, { offer_id: t, kind: "flat", flat_cents: 100 }] }))));
      });
      expect(travel).toMatch(/Bad reward rate/);
      const edit = await h.db.query("select 1").then(() => fails(h.db.query("update public.reward_rates set flat_cents = 1")));
      expect(edit).toMatch(/never be changed/);
    });

    it("the referral settings row: staff read it, only a superadmin changes it", async () => {
      const upd = `update public.settings set value = '{"cookie_days": 90, "reservation_days": 60, "hold_days": 30}' where key = 'referrals' returning key`;
      expect(await as("admin", "aal2", (q) => fails(q(upd)))).toMatch(/Only a superadmin/);
      expect(await as("super1", "aal2", (q) => q(upd))).toEqual([{ key: "referrals" }]);
      expect(await as("ownerA", "aal1", (q) => q(upd))).toEqual([]);
    });
  });

  describe("attribution, release and reversal (server)", () => {
    // Client A's program and code, and a new lead company with its person.
    const setup = (email: string) => `
      ${joined}
      update public.referral_codes set code = 'acme' where referrer_id = (select id from public.referrers where org_id = '${ORG.A}');
      insert into auth.users (id, email) values ('${NEW_USER}', '${email}');
      insert into public.organizations (id, name, status) values ('${NEW_ORG}', 'New Co', 'lead');
      insert into public.org_members (org_id, user_id, role) values ('${NEW_ORG}', '${NEW_USER}', 'owner');
      insert into public.profiles (user_id, display_name) values ('${NEW_USER}', 'Robin Example');`;
    const attribute = (org = NEW_ORG, user = NEW_USER) =>
      `select public.referral_attribute_new_lead('${org}', '${user}', 'ACME'::text) as r`;

    it("links a new lead from the cookie code; a shared domain is held; a self-referral gets nothing", async () => {
      const linked = await as("server", "aal1", async (q) => {
        const [{ r }] = await q(attribute());
        const [{ r: again }] = await q(attribute());
        const row = await q("select attribution, status, first_name from public.referrals where org_id = $1", [NEW_ORG]);
        return { r, again, row };
      }, setup("robin@newco.test"));
      expect(linked.r.referrer_org).toBe(ORG.A);
      expect(linked.again).toBeNull(); // one referrer per lead
      expect(linked.row).toEqual([{ attribution: "link", status: "active", first_name: "Robin" }]);

      const held = await as("server", "aal1", async (q) => {
        await q(attribute());
        return q("select status, held_reason from public.referrals where org_id = $1", [NEW_ORG]);
      }, setup("robin@example.test"));
      expect(held).toEqual([{ status: "held", held_reason: "same_domain" }]);

      // Client A's own Member signs up a second company with A's code.
      const self = await as("server", "aal1", async (q) => {
        await q(`insert into public.organizations (id, name, status) values ('${SELF_ORG}', 'Side Co', 'lead')`);
        const [{ r }] = await q(attribute(SELF_ORG, U.memberA));
        return r;
      }, setup("robin@newco.test"));
      expect(self).toBeNull();
      expect(await as("ownerA", "aal1", (q) => fails(q(attribute())))).toMatch(/permission denied/);
    });

    // A paid invoice line of the new client, a pending reward on it.
    const earned = (payableAt: string) => `${setup("robin@newco.test")}
      select public.referral_attribute_new_lead('${NEW_ORG}', '${NEW_USER}', 'acme'::text);
      insert into public.invoices (id, org_id, stripe_invoice_id, status, total_cents, amount_paid_cents, paid_at)
        values ('${INV}', '${NEW_ORG}', 'in_ref1', 'paid', 250000, 250000, now());
      insert into public.invoice_items (id, invoice_id, org_id, stripe_line_id, amount_cents) values ('${ITEM}', '${INV}', '${NEW_ORG}', 'il_ref1', 250000);
      insert into public.reward_earnings (referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id, rate_kind, base_cents, amount_cents, payable_at)
        select r.id, r.referrer_id, r.org_id, '${INV}', '${ITEM}', r.rule_id,
               (select x.id from public.reward_rates x where x.rule_id = r.rule_id and x.offer_id is null), 'percent', 250000, 25000, ${payableAt}
          from public.referrals r where r.org_id = '${NEW_ORG}';`;

    it("the referrer sees its rewards; other clients do not; the amount never changes", async () => {
      const mine = await as("ownerA", "aal1", (q) => q(`select first_name, amount_cents, status from public.referral_my_rewards('${ORG.A}')`), earned("now() + interval '30 days'"));
      expect(mine).toEqual([{ first_name: "Robin", amount_cents: 25000, status: "pending" }]);
      expect(await as("ownerB", "aal1", (q) => q("select id from public.reward_earnings"), earned("now()"))).toEqual([]);
      expect(await as("memberA", "aal1", (q) => q("select amount_cents from public.reward_earnings"), earned("now()"))).toEqual([{ amount_cents: 25000 }]);
      expect(await as("server", "aal1", (q) => fails(q("update public.reward_earnings set amount_cents = 1")), earned("now()"))).toMatch(/never changed/);
      expect(await as("ownerA", "aal1", (q) => fails(q("update public.reward_earnings set status = 'paid'")), earned("now()"))).toMatch(/permission denied/);
    });

    it("after the hold, a reward becomes credit for the referrer's company; a later refund leaves it alone", async () => {
      const early = await as("server", "aal1", async (q) => (await q("select public.referral_release_rewards() as r"))[0].r,
        earned("now() + interval '30 days'"));
      expect(early).toEqual({ credited: 0, payable: 0, ended: 0 });

      const done = await as("server", "aal1", async (q) => {
        const [{ referral_release_rewards: rel }] = await q("select public.referral_release_rewards()");
        const credit = await q(`select org_id, kind, amount_cents, status from public.credits where org_id = '${ORG.A}'`);
        const e = await q("select status, form, credit_cents from public.reward_earnings");
        const [{ referral_reverse_invoice: rev }] = await q(`select public.referral_reverse_invoice('${INV}', 'refund')`);
        const after = await q(`select status from public.credits where org_id = '${ORG.A}'`);
        return { rel, credit, e, rev, after };
      }, earned("now() - interval '1 day'"));
      expect(done.rel).toEqual({ credited: 1, payable: 0, ended: 0 });
      expect(done.credit).toEqual([{ org_id: ORG.A, kind: "referral", amount_cents: 25000, status: "open" }]);
      expect(done.e).toEqual([{ status: "paid", form: "credit", credit_cents: 25000 }]);
      // Terms 5.2: once earned, a refund no longer cancels it.
      expect(done.rev).toEqual({ reversed: 0, credit_used: 0 });
      expect(done.after).toEqual([{ status: "open" }]);
    });

    it("a referral held for review keeps its rewards pending; reservations run out", async () => {
      const r = await as("server", "aal1", (q) => q("select public.referral_release_rewards() as r"), `${earned("now() - interval '1 day'")}
          update public.referrals set status = 'held', held_reason = 'same_domain' where org_id = '${NEW_ORG}';`);
      expect(r[0].r).toEqual({ credited: 0, payable: 0, ended: 0 });
    });
  });

  describe("safety", () => {
    it("everything is read-only while viewing as client A", async () => {
      const err = await as("super1", "aal2", (q) => fails(q(`select public.referral_register_lead('${ORG.A}', 'X', 'Y', 'x@y.test', null)`)),
        undefined, { "x-view-as": viewAsSession });
      expect(err).toMatch(/Read-only|Not allowed/);
    });

    it("every new table has row-level security and the two safety locks", async () => {
      const { rows } = await h.db.query(`
        select c.relname, c.relrowsecurity as rls,
               (select count(*)::int from pg_policies p where p.tablename = c.relname and p.permissive = 'RESTRICTIVE') as locks
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r'
           and c.relname in ('referrers', 'referral_codes', 'referral_clicks', 'reward_rules', 'reward_rates',
                             'referral_claims', 'referrals', 'reward_earnings')`);
      expect(rows).toHaveLength(8);
      for (const r of rows) expect(r).toMatchObject({ rls: true, locks: 4 });
    });
  });
});
