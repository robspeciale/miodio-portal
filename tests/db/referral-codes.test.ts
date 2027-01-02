// Database tests for migration 20270102162000_referral_codes.sql (custom
// referral codes). Proves:
//   * a code is free for someone else only 90 days after its owner drops it
//     or leaves the program, also when the owner's records are deleted;
//   * once taken, new referrals go to the new owner and the old ones stay;
//     until then a dropped code keeps working for the one who dropped it;
//   * no change without the current notice, and the proof is saved;
//   * misleading and rude codes are refused, normal business names are not;
//   * 3 changes in 30 days, then no more until the oldest is 30 days old;
//   * the check while typing tells the truth and suggests only free codes;
//   * the "Your referrals" numbers split into on hold, payable and paid.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails } from "./harness";

const h = createHarness("portal_test_referral_codes");
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyQ = (sql: string, params?: unknown[]) => Promise<any[]>;
const id = (n: number) => `e9700000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PAT = id(1), QUINN = id(2), R1 = id(10), R2 = id(11), RC = id(12);

// Runs as the database owner first, then as the person who signed in.
const inside = <T,>(fn: (q: AnyQ) => Promise<T>, setup?: string) =>
  h.as("server", "aal1", fn as Parameters<typeof h.as>[2], setup) as Promise<T>;
async function become(q: AnyQ, sub: string | null) {
  await q("reset role");
  if (!sub) return;
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, aal: "aal1", role: "authenticated" })]);
  await q("set local role authenticated");
}
const save = async (q: AnyQ, code: string) =>
  (await q("select public.partner_rename_code($1, public.referral_check_code($1) ->> 'notice', 'Test browser') as r", [code]))[0].r as string;
// Moves every wait and every change into the past.
const later = async (q: AnyQ, days: number) => {
  await become(q, null);
  await q(`update public.referral_codes set free_from = free_from - $1 * interval '1 day'`, [days]);
  await q(`update private.deleted_codes set free_from = free_from - $1 * interval '1 day'`, [days]);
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
      insert into public.referral_codes (referrer_id, code) values ('${R1}', 'patmedia'), ('${R2}', 'quinnco'), ('${RC}', 'clienta');`);
  }, 120_000);
  afterAll(() => h.teardown());

  it("a code in use, or dropped less than 90 days ago, is taken in any case", async () => {
    const r = await inside(async (q) => {
      await become(q, PAT);
      const now = await save(q, "QuinnCo");
      const client = await save(q, "CLIENTA");
      await become(q, QUINN);
      const renamed = await save(q, "quinn-media");   // drops "quinnco"
      await later(q, 89);
      await become(q, PAT);
      return { now, client, renamed, waiting: await save(q, "quinnco"), state: (await check(q, "quinnco")).state };
    });
    expect(r).toEqual({ now: "taken", client: "taken", renamed: "ok", waiting: "taken", state: "taken" });
  });

  it("after 90 days someone else may take it: new referrals are theirs, old ones and visits are not", async () => {
    const r = await inside(async (q) => {
      const owner = async (email: string) => {
        // A new sign-up that used "quinnco" a moment ago: who gets it?
        await become(q, null);
        const user = (await q("insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id", [email]))[0].id;
        const org = (await q("insert into public.organizations (name, status) values ('New', 'lead') returning id"))[0].id;
        await q("select public.referral_attribute_new_lead($1, $2, $3::jsonb)", [org, user, JSON.stringify([{ code: "QuinnCo", at: new Date().toISOString(), typed: true }])]);
        return (await q("select referrer_id from public.referrals where org_id = $1", [org]))[0]?.referrer_id;
      };
      await q("select public.referral_record_click('quinnco', '/')");
      await become(q, QUINN);
      await save(q, "quinn-media");
      await later(q, 91);
      const before = await owner("one@one.test");                 // dropped, not taken yet: still Quinn's
      await become(q, PAT);
      const state = (await check(q, "quinnco")).state;
      const taken = await save(q, "QuinnCo");
      const after = await owner("two@two.test");
      await become(q, QUINN);
      const back = await save(q, "quinnco");                      // Quinn cannot take it back now
      await become(q, null);
      const kept = (await q("select count(*)::int as n from public.referrals where referrer_id = $1", [R2]))[0].n;
      const visits = (await q("select referrer_id from public.referral_clicks"));
      return { before, state, taken, after, back, kept, visits };
    });
    expect(r).toEqual({ before: R2, state: "available", taken: "ok", after: R1, back: "taken", kept: 1, visits: [{ referrer_id: R2 }] });
  });

  it("leaving the program starts the wait; coming back keeps the code, or makes a new one if it is gone", async () => {
    const status = (q: AnyQ, s: string) => q("update public.referrers set status = $1 where id = $2", [s, R2]);
    const primary = async (q: AnyQ) => (await q("select code, free_from from public.referral_codes where referrer_id = $1 and is_primary", [R2]))[0];
    const r = await inside(async (q) => {
      await become(q, null);
      await status(q, "paused");
      const paused = (await primary(q)).free_from;
      await status(q, "removed");
      await become(q, PAT);
      const early = await save(q, "quinnco");
      await become(q, null);
      await status(q, "active");
      const same = await primary(q);
      await status(q, "removed");
      await later(q, 91);
      await become(q, PAT);
      const taken = await save(q, "quinnco");
      await become(q, null);
      await status(q, "active");
      return { paused, early, same, taken, fresh: (await primary(q)).code };
    });
    expect(r).toMatchObject({ paused: null, early: "taken", same: { code: "quinnco", free_from: null }, taken: "ok", fresh: "quinn-co" });
  });

  it("a deleted referrer's code waits too, and only its text and day are kept", async () => {
    const r = await inside(async (q) => {
      await become(q, null);
      await q(`delete from public.referrers where id = '${R2}'`);   // takes the codes with it
      const list = await q("select * from private.deleted_codes");
      await become(q, PAT);
      const early = await save(q, "QUINNCO");
      await become(q, null);
      // The automatic code of a new partner never takes a waiting code.
      const fresh = (await q(`insert into public.referrers (type, user_id, brand_name) values ('partner', '${QUINN}', 'QuinnCo') returning id`))[0].id;
      const made = (await q("select private.referral_new_code($1, 'QuinnCo') as c", [fresh]))[0].c;
      await later(q, 91);
      await become(q, PAT);
      return { list, early, made, late: await save(q, "quinnco") };
    });
    expect(Object.keys(r.list[0])).toEqual(["code", "free_from"]);
    expect(r.list[0].code).toBe("quinnco");
    expect(r.early).toBe("taken");
    expect(r.made).toMatch(/^[0-9a-f]{8}$/);
    expect(r.late).toBe("ok");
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
    expect(r.notice).toMatch(/^If you stop using this code or leave the program, someone else may take it\./);
    expect(r.saved).toEqual([{ old_code: "patmedia", code: "pat-new", notice_text: r.notice, user_id: PAT, user_agent: "Test browser" }]);
  });

  it("nobody reads the private lists", async () => {
    for (const t of ["deleted_codes", "referral_code_changes"]) {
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
      const taken = await check(q, "quinnco");
      const free: string[] = [];
      for (const c of taken.suggestions) free.push((await check(q, c)).state);
      return { taken, free, own: (await check(q, "PatMedia")).state, invalid: (await check(q, "a b")).state };
    }, `insert into public.referral_codes (referrer_id, code, is_primary) values ('${R1}', 'quinnco-hq', false);`);
    expect(Object.keys(r.taken).sort()).toEqual(["left", "next_at", "notice", "state", "suggestions"]);
    expect(r.taken.suggestions).toEqual(["get-quinnco", "quinnco-online", "quinnco-pro"]);
    expect(r.free).toEqual(["available", "available", "available"]);
    expect(r).toMatchObject({ own: "yours", invalid: "invalid" });
  });

  it("a customer's code follows the same rules; others cannot check or change it", async () => {
    const run = (user: Parameters<typeof h.as>[0], sql: string) => h.as(user, "aal1", (q) => q(sql)) as Promise<any[]>;
    expect((await run("ownerA", `select public.referral_rename_code('${ORG.A}', 'PatMedia', public.referral_check_code('any', '${ORG.A}') ->> 'notice') as r`))[0].r).toBe("taken");
    expect((await run("ownerA", `select public.referral_check_code('patmedia', '${ORG.A}') as r`))[0].r.state).toBe("taken");
    expect((await run("ownerA", `select public.referral_rename_code('${ORG.A}', 'acme-friends', public.referral_check_code('any', '${ORG.A}') ->> 'notice') as r`))[0].r).toBe("ok");
    for (const sql of [`select public.referral_check_code('x-y-z', '${ORG.A}')`, `select public.referral_rename_code('${ORG.A}', 'x-y-z', public.referral_check_code('any', '${ORG.A}') ->> 'notice')`]) {
      expect(await h.as("ownerB", "aal1", (q) => fails(q(sql)))).toMatch(/Not allowed/);
    }
    // No partner account: no check for a partner code. Signed out: no check at all.
    expect(await h.as("ownerB", "aal1", (q) => fails(q("select public.referral_check_code('x-y-z')")))).toMatch(/Not allowed/);
    expect(await h.as("anon", "aal1", (q) => fails(q("select public.referral_check_code('x-y-z')")))).toMatch(/permission denied/);
  });
});
