// Database tests for migration 20270102162000_referral_codes.sql (custom
// referral codes). Proves:
//   * a dropped code reaches someone else only after 90 days AND when the team
//     releases it, also when the owner's records are deleted; codes that look
//     like the owner's name start blocked;
//   * once taken, new referrals go to the new owner and the old ones stay;
//     until then a dropped code keeps working for the one who dropped it;
//   * no change without the current notice, and the proof is saved;
//   * misleading and rude codes are refused, normal business names are not;
//   * 3 changes in 30 days, then no more until the oldest is 30 days old;
//   * the check while typing tells the truth and suggests only free codes;
//   * the "Your referrals" numbers split into on hold, payable and paid.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_referral_codes");
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyQ = (sql: string, params?: unknown[]) => Promise<any[]>;
const id = (n: number) => `e9700000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PAT = id(1), QUINN = id(2), R1 = id(10), R2 = id(11), RC = id(12);

// Runs as the database owner first, then as the person who signed in.
const inside = <T,>(fn: (q: AnyQ) => Promise<T>, setup?: string) =>
  h.as("server", "aal1", fn as Parameters<typeof h.as>[2], setup) as Promise<T>;
async function become(q: AnyQ, sub: string | null, aal = "aal1") {
  await q("reset role");
  if (!sub) return;
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, aal, role: "authenticated" })]);
  await q("set local role authenticated");
}
const save = async (q: AnyQ, code: string) =>
  (await q("select public.partner_rename_code($1, public.referral_check_code($1) ->> 'notice', public.referral_check_code($1) ->> 'promise', 'Test browser') as r", [code]))[0].r as string;
// A team member decides about a dropped code. Answers the error, or "".
const decide = async (q: AnyQ, code: string, reuse: "released" | "blocked") => {
  await become(q, U.admin, "aal2");
  await q("savepoint d");
  try { await q("select public.referral_code_decide($1, $2)", [code, reuse]); return ""; }
  catch (e) { await q("rollback to savepoint d"); return (e as Error).message; }
};
// Moves every wait and every change into the past.
const later = async (q: AnyQ, days: number) => {
  await become(q, null);
  await q(`update public.referral_codes set review_from = review_from - $1 * interval '1 day'`, [days]);
  await q(`update private.deleted_codes set review_from = review_from - $1 * interval '1 day'`, [days]);
  await q(`update private.referral_code_changes set changed_at = changed_at - $1 * interval '1 day'`, [days]);
};
const check = async (q: AnyQ, code: string) => (await q("select public.referral_check_code($1) as r", [code]))[0].r;

describe.skipIf(!ADMIN_URL)("referral codes", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into auth.users (id, email, email_confirmed_at) values ('${PAT}', 'pat@pat.test', now()), ('${QUINN}', 'quinn@quinn.test', now());
      insert into public.referrers (id, type, user_id, status, brand_name) values
        ('${R1}', 'partner', '${PAT}', 'active', 'Pat Media'), ('${R2}', 'partner', '${QUINN}', 'active', 'Quinn Co');
      insert into public.referrers (id, type, org_id) values ('${RC}', 'client', '${ORG.A}');
      insert into public.referral_codes (referrer_id, code) values ('${R1}', 'patmedia'), ('${R2}', 'growfast'), ('${RC}', 'clienta');`);
  }, 120_000);
  afterAll(() => h.teardown());

  it("a code in use, or dropped less than 90 days ago, is taken in any case", async () => {
    const r = await inside(async (q) => {
      await become(q, PAT);
      const now = await save(q, "GrowFast");
      const client = await save(q, "CLIENTA");
      await become(q, QUINN);
      const renamed = await save(q, "quinn-media");   // drops "growfast"
      await later(q, 89);
      const tooEarly = await decide(q, "growfast", "released");
      await become(q, PAT);
      return { now, client, renamed, tooEarly, waiting: await save(q, "growfast"), state: (await check(q, "growfast")).state };
    });
    expect(r).toEqual({ now: "taken", client: "taken", renamed: "ok", tooEarly: "Nothing to decide", waiting: "taken", state: "taken" });
  });

  it("once the team releases it, someone else may take it: new referrals are theirs, old ones and visits are not", async () => {
    const r = await inside(async (q) => {
      const owner = async (email: string) => {
        // A new sign-up that used "growfast" a moment ago: who gets it?
        await become(q, null);
        const user = (await q("insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id", [email]))[0].id;
        const org = (await q("insert into public.organizations (name, status) values ('New', 'lead') returning id"))[0].id;
        await q("select public.referral_attribute_new_lead($1, $2, $3::jsonb)", [org, user, JSON.stringify([{ code: "GrowFast", at: new Date().toISOString(), typed: true }])]);
        return (await q("select referrer_id from public.referrals where org_id = $1", [org]))[0]?.referrer_id;
      };
      await q("select public.referral_record_click('growfast', '/')");
      await become(q, QUINN);
      await save(q, "quinn-media");
      await later(q, 91);
      await become(q, PAT);
      const undecided = await save(q, "growfast");                // 90 days are over, nobody decided
      await become(q, U.admin, "aal2");
      const list = await q("select code, reuse, name_like, owner from public.referral_codes_to_review()");
      const decided = await decide(q, "growfast", "released");
      const before = await owner("one@one.test");                 // dropped, not taken yet: still Quinn's
      await become(q, PAT);
      const state = (await check(q, "growfast")).state;
      const taken = await save(q, "GrowFast");
      const after = await owner("two@two.test");
      await become(q, QUINN);
      const back = await save(q, "growfast");                      // Quinn cannot take it back now
      await become(q, null);
      const kept = (await q("select count(*)::int as n from public.referrals where referrer_id = $1", [R2]))[0].n;
      const visits = (await q("select referrer_id from public.referral_clicks"));
      return { undecided, list, decided, before, state, taken, after, back, kept, visits };
    });
    expect(r).toEqual({ undecided: "taken", list: [{ code: "growfast", reuse: null, name_like: false, owner: "Quinn Co" }], decided: "", before: R2, state: "available", taken: "ok", after: R1, back: "taken", kept: 1, visits: [{ referrer_id: R2 }] });
  });

  it("leaving the program starts the wait; coming back keeps the code, or makes a new one if it is gone", async () => {
    const status = (q: AnyQ, s: string) => q("update public.referrers set status = $1 where id = $2", [s, R2]);
    const primary = async (q: AnyQ) => (await q("select code, review_from from public.referral_codes where referrer_id = $1 and is_primary", [R2]))[0];
    const r = await inside(async (q) => {
      await become(q, null);
      await status(q, "paused");
      const paused = (await primary(q)).review_from;
      await status(q, "removed");
      await become(q, PAT);
      const early = await save(q, "growfast");
      await become(q, null);
      await status(q, "active");
      const same = await primary(q);
      await status(q, "removed");
      await later(q, 91);
      await decide(q, "growfast", "released");
      await become(q, PAT);
      const taken = await save(q, "growfast");
      await become(q, null);
      await status(q, "active");
      return { paused, early, same, taken, fresh: (await primary(q)).code };
    });
    expect(r).toMatchObject({ paused: null, early: "taken", same: { code: "growfast", review_from: null }, taken: "ok", fresh: "quinn-co" });
  });

  it("a deleted referrer's code waits too, and nothing about the owner is kept", async () => {
    const r = await inside(async (q) => {
      await become(q, null);
      await q(`delete from public.referrers where id = '${R2}'`);   // takes the codes with it
      const list = await q("select * from private.deleted_codes");
      await become(q, PAT);
      const early = await save(q, "GROWFAST");
      await become(q, null);
      // The automatic code of a new partner never takes a waiting code.
      const fresh = (await q(`insert into public.referrers (type, user_id, brand_name) values ('partner', '${QUINN}', 'GrowFast') returning id`))[0].id;
      const made = (await q("select private.referral_new_code($1, 'GrowFast') as c", [fresh]))[0].c;
      await later(q, 91);
      await become(q, PAT);
      const undecided = await save(q, "growfast");
      await decide(q, "growfast", "released");
      await become(q, null);
      await q("update public.referrers set brand_name = 'Other' where id = $1", [fresh]);   // else "growfast" is someone's name
      await become(q, PAT);
      const late = await save(q, "growfast");
      await become(q, null);
      return { list, early, made, undecided, late, left: await q("select * from private.deleted_codes") };
    });
    expect(Object.keys(r.list[0])).toEqual(["code", "review_from", "reuse", "name_like"]);
    // Its owner is already gone, so the portal cannot tell a name: blocked.
    expect(r.list[0]).toMatchObject({ code: "growfast", reuse: "blocked", name_like: true });
    expect(r).toMatchObject({ undecided: "taken", left: [] });
    expect(r.early).toBe("taken");
    expect(r.made).toMatch(/^[0-9a-f]{8}$/);
    expect(r.late).toBe("ok");
  });

  it("a code that looks like the owner's or the company's name starts blocked", async () => {
    const r = await inside(async (q) => {
      await become(q, null);
      await q("update auth.users set raw_user_meta_data = '{\"full_name\":\"Quinn Hollander\"}' where id = $1", [QUINN]);
      const like: Record<string, boolean> = {};
      for (const c of ["quinn", "QuinnCo", "quinn-2027", "the-hollander-way", "holland", "growfast", "web-deals"]) {
        like[c] = (await q("select private.referral_code_like_name($1, $2) as r", [R2, c]))[0].r;
      }
      await become(q, PAT);
      await save(q, "growth-now");           // drops "patmedia", Pat's brand name
      await become(q, U.ownerA);
      await q(`select public.referral_rename_code('${ORG.A}', 'web-deals', public.referral_check_code('any', '${ORG.A}') ->> 'notice', public.referral_check_code('any', '${ORG.A}') ->> 'promise')`);   // drops "clienta"
      await later(q, 91);
      await become(q, U.admin, "aal2");
      const list = await q("select code, reuse, name_like from public.referral_codes_to_review() order by code");
      await become(q, QUINN);
      return { like, list, taken: await save(q, "patmedia") };
    });
    expect(r.like).toEqual({ quinn: true, QuinnCo: true, "quinn-2027": true, "the-hollander-way": true, holland: true, growfast: false, "web-deals": false });
    expect(r.list).toEqual([{ code: "clienta", reuse: "blocked", name_like: true }, { code: "patmedia", reuse: "blocked", name_like: true }]);
    expect(r.taken).toBe("taken");
  });

  it("only the team sees the list and decides", async () => {
    for (const user of ["ownerA", "anon"] as const) {
      for (const sql of ["select * from public.referral_codes_to_review()", "select public.referral_code_decide('growfast', 'released')",
        "select * from public.referral_code_requests_waiting()", "select public.referral_code_request_decide(gen_random_uuid(), true, null)",
        "select public.referral_codes_chosen()", "select public.referral_code_review(1, true, null)", "select public.referral_code_remove('growfast', null, 'x')"]) {
        expect(await h.as(user, "aal1", (q) => fails(q(sql)))).toMatch(/Not allowed|permission denied/);
      }
    }
    expect(await h.as("admin", "aal1", (q) => fails(q("select * from public.referral_codes_to_review()")))).toMatch(/Not allowed/);   // no two-factor
  });

  // "Never reuse this code". ask answers the error, or "".
  const ask = async (q: AnyQ, code: string, grounds = "{my_name}", org: string | null = null) => {
    await q("savepoint a");
    try { await q("select public.referral_code_request($1, $2, $3, '  my details ')", [code, org, grounds]); return ""; }
    catch (e) { await q("rollback to savepoint a"); return (e as Error).message; }
  };
  const requests = async (q: AnyQ) => { await become(q, U.admin, "aal2"); return q("select * from public.referral_code_requests_waiting()"); };

  it("a request holds the code; approved means nobody else, ever, also after the owner's records go", async () => {
    const r = await inside(async (q) => {
      await become(q, QUINN);
      await save(q, "other-word");                                   // drops "growfast"
      const wrong = [await ask(q, "growfast", "{}"), await ask(q, "growfast", "{because}"), await ask(q, "patmedia")];
      await later(q, 91);
      await decide(q, "growfast", "released");
      await become(q, QUINN);
      const first = await ask(q, "GrowFast", "{nickname,brand}");
      const again = await ask(q, "growfast");
      const [waiting] = await requests(q);
      const hidden = (await q("select code from public.referral_codes_to_review()")).length;
      const held = await decide(q, "growfast", "released");
      await become(q, PAT);
      const taken = await save(q, "growfast");
      await become(q, U.admin, "aal2");
      const answer = (await q("select public.referral_code_request_decide($1, true, null) as r", [waiting.id]))[0].r;
      const release = await decide(q, "growfast", "released");
      await become(q, QUINN);
      const mine = (await q("select public.referral_my_codes() as r"))[0].r;
      const back = await save(q, "growfast");                        // the owner may use it again
      await save(q, "third-word");                                   // and drop it again: still banned
      await become(q, null);
      const reuse = (await q("select reuse from public.referral_codes where code = 'growfast'"))[0].reuse;
      await q("delete from public.referrers where id = $1", [R2]);
      const kept = await q("select reuse from private.deleted_codes where code = 'growfast'");
      const left = await q("select * from private.referral_code_requests");
      await later(q, 1000);
      const late = await decide(q, "growfast", "released");
      await become(q, PAT);
      return { wrong, first, again, waiting, hidden, held, taken, answer, release, mine, back, reuse, kept, left, late, last: (await check(q, "growfast")).state };
    });
    expect(r.wrong).toEqual(["Choose a reason", "Choose a reason", "Not your code"]);
    expect(r.first).toBe("");
    expect(r.again).toMatch(/unique/);
    expect(r.waiting).toMatchObject({ code: "growfast", owner: "Quinn Co", grounds: ["brand", "nickname"], details: "my details", name_like: false });
    expect(r).toMatchObject({ hidden: 0, held: "Nothing to decide", taken: "taken", release: "Nothing to decide", back: "ok", reuse: "banned",
      kept: [{ reuse: "banned" }], left: [], late: "Nothing to decide", last: "taken" });
    expect(r.answer).toMatchObject({ code: "growfast", user_id: QUINN });
    expect(r.mine.find((c: { code: string }) => c.code === "growfast")).toEqual({ code: "growfast", in_use: false, request: "approved", answer: null });
  });

  it("a denied request needs a reason, and the code goes back to the normal path", async () => {
    const r = await inside(async (q) => {
      await become(q, U.ownerA);
      const asked = await ask(q, "clienta", "{business_name}", ORG.A);   // the code they use now, as when leaving
      const [waiting] = await requests(q);
      await q("savepoint n");
      const none = await fails(q("select public.referral_code_request_decide($1, false, '  ')", [waiting.id]));
      await q("rollback to savepoint n");
      await q("select public.referral_code_request_decide($1, false, 'It is a general word.')", [waiting.id]);
      await become(q, U.ownerA);
      const mine = (await q("select public.referral_my_codes($1) as r", [ORG.A]))[0].r;
      await become(q, U.ownerB);
      const other = (await q("select public.referral_my_codes($1) as r", [ORG.A]))[0].r;
      const notTheirs = await ask(q, "clienta", "{my_name}", ORG.A);
      return { asked, none, mine, other, notTheirs };
    });
    expect(r).toMatchObject({ asked: "", other: [], notTheirs: "Not allowed" });
    expect(r.none).toMatch(/needs a reason/);
    expect(r.mine).toEqual([{ code: "clienta", in_use: true, request: "denied", answer: "It is a general word." }]);
  });

  it("a code that looks like someone else's name or brand waits for the team; the old one stays", async () => {
    const r = await inside(async (q) => {
      await become(q, null);
      const match: Record<string, string | null> = {};
      for (const c of ["nike-deals", "n1ke", "snike", "mygoogleguy", "G00GLE", "pineapple", "apple-help", "quinnco-fan", "patmedia-2", "growth-now", "target-growth"]) {
        match[c] = (await q("select private.referral_code_match($1, $2) as r", [R1, c]))[0].r;
      }
      await become(q, PAT);
      const states = [(await check(q, "nike-deals")).state, (await check(q, "quinnco-fan")).state];   // names are not told here
      const asked = await save(q, "nike-deals");
      const waiting = await check(q, "nike-deals");
      await become(q, QUINN);
      const other = await save(q, "NIKE-deals");                     // held for Pat
      await become(q, PAT);
      const second = await save(q, "quinnco-fan");                   // replaces the first request
      await become(q, U.admin, "aal2");
      const list = (await q("select public.referral_codes_chosen() as r"))[0].r;
      await become(q, null);
      const still = (await q("select code from public.referral_codes where referrer_id = $1", [R1]));
      await become(q, U.admin, "aal2");
      const ok = (await q("select public.referral_code_review($1, true, null) as r", [list.waiting[0].id]))[0].r;
      const recent = (await q("select public.referral_codes_chosen() as r"))[0].r;
      await become(q, PAT);
      const third = await save(q, "google-pat");
      const fourth = await save(q, "fine-word");                     // requests count too: 3 in 30 days
      await become(q, U.admin, "aal2");
      const last = (await q("select public.referral_codes_chosen() as r"))[0].r.waiting[0];
      const no = (await q("select public.referral_code_review($1, false, 'Google owns it') as r", [last.id]))[0].r;
      await become(q, null);
      return { match, states, asked, waiting, other, second, list, still, ok, recent, third, fourth, no,
        now: (await q("select code from public.referral_codes where referrer_id = $1 and is_primary", [R1]))[0].code };
    });
    expect(r.match).toEqual({ "nike-deals": "brand", n1ke: "brand", snike: null, mygoogleguy: "brand", G00GLE: "brand", pineapple: null, "apple-help": "brand",
      "quinnco-fan": "name", "patmedia-2": null, "growth-now": null, "target-growth": "brand" });
    expect(r).toMatchObject({ states: ["review", "available"], asked: "review", waiting: { state: "review", waiting: "nike-deals" }, other: "taken",
      second: "review", still: [{ code: "patmedia" }], third: "review", fourth: "limit", now: "quinnco-fan" });
    expect(r.list.waiting).toHaveLength(1);
    expect(r.list.waiting[0]).toMatchObject({ code: "quinnco-fan", owner: "Pat Media", matched: "name" });
    expect(r.ok).toMatchObject({ code: "quinnco-fan", old: "patmedia", notice: expect.stringMatching(/^If you stop/) });
    expect(r.ok.emails).toHaveLength(1);
    expect(r.recent).toMatchObject({ waiting: [], recent: [{ code: "quinnco-fan" }] });
    expect(r.no).toMatchObject({ code: "google-pat", old: null });
  });

  it("the team can take any code away at once, and give another", async () => {
    const r = await inside(async (q) => {
      await become(q, null);
      await q("select public.referral_record_click('growfast', '/')");
      await become(q, U.admin, "aal2");
      const attempt = async (code: string, next: string | null, why: string) => {
        await q("savepoint t");
        try { return (await q("select public.referral_code_remove($1, $2, $3) as r", [code, next, why]))[0].r; }
        catch (e) { await q("rollback to savepoint t"); return (e as Error).message; }
      };
      const bad = [await attempt("growfast", null, " "), await attempt("nothing-here", null, "x"), await attempt("growfast", "patmedia", "x")];
      const chosen = await attempt("GROWFAST", "better-word", "A brand");
      const random = await attempt("better-word", null, "Again");
      await become(q, PAT);
      const taken = await save(q, "growfast");
      await become(q, null);
      await q("select public.referral_record_click('growfast', '/')");   // an old link: counts for nobody
      const codes = await q("select code, is_primary from public.referral_codes where referrer_id = $1 and is_primary", [R2]);
      const visits = (await q("select count(*)::int as n from public.referral_clicks where referrer_id = $1", [R2]))[0].n;
      return { bad, chosen, random, taken, codes, visits };
    });
    expect(r.bad).toEqual(["Give a reason", "No such code", "The new code is not free"]);
    expect(r.chosen).toMatchObject({ code: "growfast", new: "better-word" });
    expect(r.random.new).toMatch(/^[0-9a-f]{8}$/);
    expect(r).toMatchObject({ taken: "taken", codes: [{ code: r.random.new, is_primary: true }], visits: 1 });
  });

  it("no change without the current notice; the accepted words are saved", async () => {
    const r = await inside(async (q) => {
      await become(q, PAT);
      const attempt = async (sql: string) => {
        await q("savepoint s");
        const message = await fails(q(sql));
        await q("rollback to savepoint s");
        return message;
      };
      const none = await attempt("select public.partner_rename_code('pat-new')");
      const wrong = await attempt("select public.partner_rename_code('pat-new', 'other words')");
      const notice = (await check(q, "pat-new")).notice;
      await save(q, "pat-new");
      await become(q, null);
      return { none, wrong, notice, saved: await q("select old_code, code, notice_text, user_id, user_agent from private.referral_code_changes") };
    });
    expect(r.none).toMatch(/Accept the current notice/);
    expect(r.wrong).toMatch(/Accept the current notice/);
    expect(r.notice).toMatch(/^If you stop using this code or leave the program, someone else may take it after 90 days\./);
    expect(r.saved).toEqual([{ old_code: "patmedia", code: "pat-new", notice_text: r.notice, user_id: PAT, user_agent: "Test browser" }]);
  });

  it("nobody reads the private lists", async () => {
    for (const t of ["deleted_codes", "referral_code_changes", "referral_code_requests", "brand_words"]) {
      expect(await inside(async (q) => { await become(q, PAT); return fails(q(`select * from private.${t}`)); })).toMatch(/permission denied/);
      expect(await h.as("super1", "aal2", (q) => fails(q(`select * from private.${t}`)))).toMatch(/permission denied/);
    }
  });

  it("misleading and rude codes are refused, normal names are not", async () => {
    const bad = ["miodio", "MioDio-deals", "m1odio", "mio-dio", "admin", "adm1n", "support", "pat-admin", "sh1t-happens", "big-ass"];
    const good = ["class-act", "bass-pro", "tech-support-pros", "scottadmins", "sussex-web", "team-rivera", "pat2027", "cocktail-bar", "essex-seo"];
    const r = await inside(async (q) => {
      await become(q, PAT);
      const states: Record<string, string> = {};
      for (const c of [...bad, ...good]) states[c] = (await check(q, c)).state;
      return { states, saved: await save(q, "MioDio-deals") };
    });
    expect(bad.filter((c) => r.states[c] !== "blocked")).toEqual([]);
    expect(good.filter((c) => r.states[c] !== "available")).toEqual([]);
    expect(r.saved).toBe("blocked");
  });

  it("3 changes in 30 days, then a wait; saving the same code again costs nothing", async () => {
    const r = await inside(async (q) => {
      await become(q, PAT);
      const same = await save(q, "patmedia");
      const start = (await check(q, "patmedia"));
      const three = [await save(q, "pat-one"), await save(q, "pat-two"), await save(q, "patmedia")];   // back to an old one counts
      const fourth = await save(q, "pat-four");
      const full = await check(q, "pat-four");
      await become(q, null);
      await q(`update private.referral_code_changes set changed_at = now() - interval '31 days'
                where id = (select min(id) from private.referral_code_changes)`);
      await become(q, PAT);
      return { same, start, three, fourth, full, later: await save(q, "pat-four") };
    });
    expect(r.same).toBe("ok");
    expect(r.start).toMatchObject({ state: "current", left: 3, next_at: null });
    expect(r.three).toEqual(["ok", "ok", "ok"]);
    expect(r.fourth).toBe("limit");
    expect(r.full).toMatchObject({ state: "available", left: 0 });
    expect(Math.round((Date.parse(r.full.next_at) - Date.now()) / 86_400_000)).toBe(30);
    expect(r.later).toBe("ok");
  });

  it("the check suggests up to three free codes for a taken one, and never says whose it is", async () => {
    const r = await inside(async (q) => {
      await become(q, PAT);
      const taken = await check(q, "growfast");
      const free: string[] = [];
      for (const c of taken.suggestions) free.push((await check(q, c)).state);
      return { taken, free, own: (await check(q, "PatMedia")).state, invalid: (await check(q, "a b")).state };
    }, `insert into public.referral_codes (referrer_id, code, is_primary) values ('${R1}', 'growfast-hq', false);`);
    expect(Object.keys(r.taken).sort()).toEqual(["left", "next_at", "notice", "promise", "state", "suggestions", "waiting"]);
    expect(r.taken.suggestions).toEqual(["get-growfast", "growfast-online", "growfast-pro"]);
    expect(r.free).toEqual(["available", "available", "available"]);
    expect(r).toMatchObject({ own: "yours", invalid: "invalid" });
  });

  it("a customer's code follows the same rules; others cannot check or change it", async () => {
    const run = (user: Parameters<typeof h.as>[0], sql: string) => h.as(user, "aal1", (q) => q(sql)) as Promise<any[]>;
    expect((await run("ownerA", `select public.referral_rename_code('${ORG.A}', 'PatMedia', public.referral_check_code('any', '${ORG.A}') ->> 'notice', public.referral_check_code('any', '${ORG.A}') ->> 'promise') as r`))[0].r).toBe("taken");
    expect((await run("ownerA", `select public.referral_check_code('patmedia', '${ORG.A}') as r`))[0].r.state).toBe("taken");
    expect((await run("ownerA", `select public.referral_rename_code('${ORG.A}', 'acme-friends', public.referral_check_code('any', '${ORG.A}') ->> 'notice', public.referral_check_code('any', '${ORG.A}') ->> 'promise') as r`))[0].r).toBe("ok");
    for (const sql of [`select public.referral_check_code('x-y-z', '${ORG.A}')`, `select public.referral_rename_code('${ORG.A}', 'x-y-z', public.referral_check_code('any', '${ORG.A}') ->> 'notice', public.referral_check_code('any', '${ORG.A}') ->> 'promise')`]) {
      expect(await h.as("ownerB", "aal1", (q) => fails(q(sql)))).toMatch(/Not allowed/);
    }
    // No partner account: no check for a partner code. Signed out: no check at all.
    expect(await h.as("ownerB", "aal1", (q) => fails(q("select public.referral_check_code('x-y-z')")))).toMatch(/Not allowed/);
    expect(await h.as("anon", "aal1", (q) => fails(q("select public.referral_check_code('x-y-z')")))).toMatch(/permission denied/);
  });
});
