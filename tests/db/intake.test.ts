// Database tests for migration 20261212105000_intake_chat.sql (the AI
// Intake Chat and the session-host brief):
//   * the two seeded instructions exist, and only a superadmin (after
//     two-factor) saves a new version, which is audited;
//   * the chat's turn and plan saves work only for the visitor who owns the
//     chat, and only the server may call them;
//   * briefs get the next version number, keep the model and prompt version,
//     and are NEVER readable by the lead or any client;
//   * staff notes beside the brief: the team on that lead only;
//   * who hears that a brief is ready (the confirmed host, else the deal owner).
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_intake_db");
const as = h.as;

const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ANON = id(1); // an anonymous visitor (Supabase anonymous sign-in)
const OTHER = id(2); // a different anonymous visitor
const S_ANON = id(10); // the anonymous visitor's chat
const S_LEAD = id(11); // the lead's chat (already linked to Lead Co)
const DEAL = id(20);
const BRIEF = id(30);

describe.skipIf(!ADMIN_URL)("intake chat and briefs", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into auth.users (id, email) values ('${ANON}', null), ('${OTHER}', null);
      insert into public.intake_sessions (id, user_id) values ('${S_ANON}', '${ANON}');
      insert into public.intake_sessions (id, user_id, org_id, email) values ('${S_LEAD}', '${U.lead}', '${ORG.L}', 'lead@example.test');
      insert into public.deals (id, org_id, stage_id, kind, title, source, owner_id) values
        ('${DEAL}', '${ORG.L}', (select id from public.pipeline_stages where key = 'new_lead'), 'lead', 'Lead Co', 'site_chat', '${U.manager2}');
      insert into public.lead_briefs (id, org_id, intake_session_id, version, brief, model, prompt_version)
        values ('${BRIEF}', '${ORG.L}', '${S_LEAD}', 1, '{"ai_read": "Hands-on owner"}', 'Test Model', 'intake_chat.brief v1');
    `);
  });
  afterAll(() => h.teardown());

  describe("the editable instructions", () => {
    // Version 1 of each, then version 2 from the Strategy Session rename
    // (migration 20261214100000), which only swaps the session's name. The
    // chat's version 3 is the sales-rep rewrite (migration 20261221130000)
    // and its version 4 gets the full picture before recommending (20261222120000).
    it("start at version 1; the newest use the Strategy Session name", async () => {
      const rows = await as("super1", "aal2", (q) => q("select key, version, body from public.ai_prompts where key like 'intake_chat.%' order by key, version"));
      expect(rows.map((r) => `${r.key} v${r.version}`)).toEqual(["intake_chat.brief v1", "intake_chat.brief v2", "intake_chat.fit_rules v1", "intake_chat.fit_rules v2", "intake_chat.fit_rules v3", "intake_chat.fit_rules v4", "intake_chat.fit_rules v5", "intake_chat.fit_rules v6", "intake_chat.fit_rules v7", "intake_chat.fit_rules v8", "intake_chat.fit_rules v9", "intake_chat.fit_rules v10", "intake_chat.fit_rules v11", "intake_chat.fit_rules v12", "intake_chat.fit_rules v13", "intake_chat.fit_rules v14", "intake_chat.fit_rules v15"]);
      const fit = String(rows[9].body);
      expect(fit).toContain("MioDio Command Center");
      expect(fit).toContain("Strategy Session");
      expect(fit).not.toContain("Clarity Session");
      expect(fit).toContain("First understand, then recommend.");
      expect(fit).toContain("WHEN THE RECOMMENDATION IS NOT WHAT THEY WANT");
      expect(fit).toContain("HOW YOU SOUND"); // friendly and fun (Rob, 2026-12-22)
      expect(fit).toContain("It includes automations too: the AI bots inside it run and maintain them"); // Command Center
      expect(fit).toContain("they want your opinion, so give it"); // "what would you recommend?" gets an answer
      const tenth = String(rows[11].body);
      expect(tenth).toContain("free 30-minute plan review"); // the free call, not the paid session (Rob, 2026-12-23)
      expect(tenth).not.toMatch(/20.minute/); // it lasts 30 minutes (Rob, 2026-12-30)
      expect(tenth.replaceAll("30-minute", "20-minute")).toBe(String(rows[10].body)); // and nothing else changed
      const newest = String(rows[12].body);
      expect(newest).toContain("so up to $4,500 a week"); // it adds up what the problem costs (Rob, 2026-12-31)
      expect(newest).not.toContain("Never state a dollar amount you worked out yourself"); // the old rule that stopped it
      expect(newest).toContain("once you have asked about a topic (such as scheduling or invoices), it is used up"); // no question twice
      // Who gets Command Center and when AI Fibers may be offered (Rob, 2026-12-31). Every changed sentence was found.
      const mcc = String(rows[13].body);
      expect(mcc).toContain("ChatGPT, Copilot, Claude, Grok and Gemini"); // it asks about tech and AI first
      expect(mcc).toContain("Never offer, recommend or hint at AI Fibers before you know");
      expect(mcc).toContain("Fits people who are not techy AND people who are");
      expect(mcc).toContain("that their current AI lets them export"); // never a promise of everything
      expect(mcc).toContain("an AI already built in, Grok");
      expect(mcc).toContain("fit beats budget");
      expect(mcc).not.toContain("lean toward AI Fibers");
      // Weak spots from the live test of 2026-12-31. Every changed sentence was found.
      const fixed = String(rows[14].body);
      expect(fixed).toContain("from then on never ask for, or suggest, another problem"); // "that's all of it" is believed
      expect(fixed).toContain("Skip this check once they have told you that is everything");
      expect(fixed).toContain("ask only whether it sounds right to them");
      expect(fixed).toContain("wait for the answer before you recommend anything"); // keep their AI, or something new?
      expect(fixed).toContain("Never offer it as a way to keep AI out of their accounts");
      expect(fixed).toContain("it has to be connected to the client's own accounts, such as email and texting"); // for full automation (Rob)
      // The free Clarity Call first for everything, which they may skip to buy (Rob, 2027-01-02).
      const orders = String(rows[16].body);
      for (const part of ["Always suggest the free Clarity Call first", "They never have to take it.", "When these instructions hold a PRICE LIST",
        "a free Clarity Call with the team, or buying it right here", "50% now and 50% on delivery", "typically ready in about 10 business days", "a DELIVERY line, its days count instead", "by bank or by card at the same price",
        "It is a choice, never a must", "Nobody needs it to order something on the PRICE LIST", "Never say that the build costs less unless its price",
        "give the AI Fiber prices from the PRICE LIST", "Without a price in these instructions"]) expect(orders).toContain(part);
      expect(orders).not.toMatch(/plan review/i);
      expect(fit).toContain("You cannot book, so never say a time is booked"); // only the portal books
      expect(fit.startsWith("You are the chat on miodiollc.com")).toBe(true); // no stray blank lines
    });

    it("a superadmin saves a new version, which is audited; nobody else can", async () => {
      const result = await as("super1", "aal2", async (q) => {
        const [{ v }] = await q(`select public.intake_prompt_save('intake_chat.fit_rules', '  New rules  ') as v`);
        const [row] = await q(`select body from public.ai_prompts where key = 'intake_chat.fit_rules' and version = 16`);
        await q("reset role");
        const audit = await q(`select action from public.audit_log where target_table = 'ai_prompts' and at = now()`);
        return { v, body: row.body, audit: audit.map((a) => a.action) };
      });
      expect(result).toEqual({ v: 16, body: "New rules", audit: ["ai_prompts.insert"] });

      const save = "select public.intake_prompt_save('intake_chat.brief', 'x')";
      expect(await as("super1", "aal1", (q) => fails(q(save)))).toMatch(/Not allowed/); // no two-factor yet
      for (const who of ["admin", "manager1", "lead", "ownerA"] as const) {
        expect(await as(who, "aal2", (q) => fails(q(save)))).toMatch(/Not allowed/);
      }
      expect(await as("super1", "aal2", (q) => fails(q("select public.intake_prompt_save('assistant.rules', 'x')")))).toMatch(/Unknown/);
      // The AI Assistant's instructions are edited on the same page (a new version).
      expect(await as("super1", "aal2", async (q) => (await q("select public.intake_prompt_save('assistant.instructions', 'Be kind') as v"))[0].v)).toBeGreaterThan(1);
      expect(await as("super1", "aal2", (q) => fails(q("select public.intake_prompt_save('intake_chat.brief', '   ')")))).toMatch(/empty/);
    });
  });

  describe("chat saves (server only, owner only)", () => {
    const turn = (session: string, user: string) => `select public.intake_chat_save('${session}', '${user}',
      '{"entries": [{"role": "user", "text": "We drown in invoices", "at": "2026-12-12T10:00:00Z"}],
        "budget": {"low_cents": 300000, "high_cents": 600000}, "answers": {"tools": "Gmail"}}'::jsonb)`;

    it("the server saves a turn for the chat's own visitor", async () => {
      const row = await as("server", "aal1", async (q) => {
        await q(turn(S_ANON, ANON));
        await q(`select public.intake_chat_save('${S_ANON}', '${ANON}', '{"mode": "scripted"}'::jsonb)`);
        const [s] = await q(`select transcript, answers, budget_range::text as b, chat_mode from public.intake_sessions where id = '${S_ANON}'`);
        await q("reset role");
        const audit = await q(`select action from public.audit_log where target_id = '${S_ANON}' and at = now()`);
        return { ...s, audit: audit.map((a) => a.action) } as Record<string, unknown>;
      });
      expect(row).toMatchObject({ b: "[300000,600000)", chat_mode: "scripted", answers: { tools: "Gmail" }, audit: ["intake_sessions.scripted"] });
      expect(row.transcript).toEqual([{ role: "user", text: "We drown in invoices", at: "2026-12-12T10:00:00Z" }]);
    });

    it("another visitor's id, a bad entry or a bad budget is refused", async () => {
      expect(await as("server", "aal1", (q) => fails(q(turn(S_ANON, OTHER))))).toMatch(/Not this visitor/);
      expect(await as("server", "aal1", (q) => fails(q(
        `select public.intake_chat_save('${S_ANON}', '${ANON}', '{"entries": [{"role": "system", "text": "x"}]}'::jsonb)`)))).toMatch(/Bad transcript/);
      expect(await as("server", "aal1", (q) => fails(q(
        `select public.intake_chat_save('${S_ANON}', '${ANON}', '{"budget": {"low_cents": 500, "high_cents": 100}}'::jsonb)`)))).toMatch(/Bad budget/);
    });

    it("the transcript keeps only its newest 400 entries", async () => {
      const kept = await as("server", "aal1", async (q) => {
        const many = JSON.stringify(Array.from({ length: 405 }, (_, i) => ({ role: "user", text: `m${i}` })));
        await q(`select public.intake_chat_save('${S_ANON}', '${ANON}', jsonb_build_object('entries', $1::jsonb))`, [many]);
        const [s] = await q(`select transcript from public.intake_sessions where id = '${S_ANON}'`);
        return s.transcript as { text: string }[];
      });
      expect(kept).toHaveLength(400);
      expect(kept[0].text).toBe("m5");
      expect(kept[399].text).toBe("m404");
    });

    it("the plan holds only active offers; picks that left the plan are dropped", async () => {
      const plan = await as("server", "aal1", async (q) => {
        const [{ p }] = await q(`select public.intake_chat_save_plan('${S_ANON}',
          '[{"offer": "ai_fibers", "reason": "Built for you"}]', '[{"offer": "custom_software", "reason": "Later"}]') as p`);
        await q(`update public.live_plans set picks = '["ai_fibers", "custom_software"]' where id = '${p}'`);
        await q(`select public.intake_chat_save_plan('${S_ANON}', '[{"offer": "ai_fibers", "reason": "Still"}]', '[]')`);
        const [row] = await q(`select id, user_id, picks, recommendations from public.live_plans where intake_session_id = '${S_ANON}'`);
        return { same: row.id === p, user: row.user_id, picks: row.picks, recs: row.recommendations };
      });
      expect(plan).toEqual({ same: true, user: ANON, picks: ["ai_fibers"], recs: [{ offer: "ai_fibers", reason: "Still" }] });
      expect(await as("server", "aal1", (q) => fails(q(
        `select public.intake_chat_save_plan('${S_ANON}', '[{"offer": "made_up", "reason": "x"}]', '[]')`)))).toMatch(/active offers/);
    });

    it("browsers (visitors, leads, staff) cannot call the server functions", async () => {
      const calls = [
        turn(S_ANON, ANON),
        `select public.intake_chat_save_plan('${S_ANON}', '[]', '[]')`,
        `select public.intake_brief_save('${ORG.L}', null, '{}', 'm', 'v')`,
        `select public.intake_brief_recipient('${ORG.L}')`,
      ];
      for (const sql of calls) {
        for (const who of ["lead", "super1", "anon"] as const) {
          expect(await as(who, "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
        }
      }
    });
  });

  describe("briefs", () => {
    it("the server adds the next version with its model and prompt version", async () => {
      const row = await as("server", "aal1", async (q) => {
        const [{ v }] = await q(`select public.intake_brief_save('${ORG.L}', '${S_LEAD}', '{"source": "ai"}', 'Claude Haiku 5.5', 'intake_chat.brief v1') as v`);
        const [b] = await q(`select model, prompt_version from public.lead_briefs where org_id = '${ORG.L}' and version = $1`, [v]);
        return { v, ...b };
      });
      expect(row).toEqual({ v: 2, model: "Claude Haiku 5.5", prompt_version: "intake_chat.brief v1" });
    });

    it("the lead (and any client) can never read a brief or its notes", async () => {
      await h.db.query(`insert into public.lead_brief_notes (org_id, brief_id, author_id, body) values ('${ORG.L}', '${BRIEF}', '${U.manager2}', 'Call after 3')`);
      for (const who of ["lead", "ownerA", "memberA", "ownerB"] as const) {
        expect(await as(who, "aal2", (q) => q("select id from public.lead_briefs"))).toEqual([]);
        expect(await as(who, "aal2", (q) => q("select id from public.lead_brief_notes"))).toEqual([]);
        expect(await as(who, "aal2", (q) => fails(q(
          `insert into public.lead_brief_notes (org_id, body) values ('${ORG.L}', 'mine')`)))).toMatch(/row-level security/);
      }
      // The team on that lead does read it: the deal's owner and the superadmins.
      expect(await as("manager2", "aal2", (q) => q("select id from public.lead_briefs"))).toEqual([{ id: BRIEF }]);
      expect((await as("super1", "aal2", (q) => q("select id from public.lead_brief_notes"))).length).toBe(1);
      // A manager who does not work on the lead sees nothing.
      expect(await as("manager1", "aal2", (q) => q("select id from public.lead_briefs"))).toEqual([]);
    });

    it("staff on the lead add notes under their own name; nobody edits the brief", async () => {
      const added = await as("manager2", "aal2", async (q) => {
        await q(`insert into public.lead_brief_notes (org_id, brief_id, body) values ('${ORG.L}', '${BRIEF}', 'Prefers mornings')`);
        return q("select author_id from public.lead_brief_notes where body = 'Prefers mornings'");
      });
      expect(added).toEqual([{ author_id: U.manager2 }]);
      expect(await as("manager2", "aal2", (q) => fails(q(
        `insert into public.lead_brief_notes (org_id, author_id, body) values ('${ORG.L}', '${U.super1}', 'x')`)))).toMatch(/permission denied/);
      expect(await as("manager1", "aal2", (q) => fails(q(
        `insert into public.lead_brief_notes (org_id, body) values ('${ORG.L}', 'x')`)))).toMatch(/row-level security/);
      expect(await as("manager2", "aal1", (q) => fails(q(
        `insert into public.lead_brief_notes (org_id, body) values ('${ORG.L}', 'x')`)))).toMatch(/row-level security/);
      for (const sql of [`update public.lead_briefs set brief = '{}'`, `update public.lead_brief_notes set body = 'x'`, `delete from public.lead_brief_notes`]) {
        expect(await as("super1", "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
    });

    it("the brief alert goes to the deal's owner until a session is confirmed, then to its host", async () => {
      const who = (setup?: string) => as("server", "aal1",
        async (q) => (await q(`select public.intake_brief_recipient('${ORG.L}') as u`))[0].u, setup);
      expect(await who()).toBe(U.manager2);
      const booking = (status: string) => `insert into public.bookings (org_id, booking_type, cal_booking_uid, starts_at, ends_at,
          attendee_name, attendee_email, host_id, status)
        values ('${ORG.L}', 'clarity_remote', 'cal-${status}', now() + interval '1 day', now() + interval '1 day 1 hour',
          'Lee', 'lead@example.test', '${U.manager1}', '${status}')`;
      expect(await who(booking("held"))).toBe(U.manager2);
      expect(await who(booking("confirmed"))).toBe(U.manager1);
      // No brief yet: nobody.
      expect(await as("server", "aal1", async (q) => (await q(`select public.intake_brief_recipient('${ORG.A}') as u`))[0].u)).toBeNull();
    });
  });
});
