// Database security tests for the toolkit, the newsletter and the exit
// offer (migration 20261212107000_toolkit_newsletter.sql).
//
// Checks, against a real database built from every migration:
//   * toolkit_items by audience: signed-out visitors read only published
//     "public" items (RLS rule 6); a lead reads public + lead; a client
//     reads public + lead + client; only content.manage writes, category
//     included; toolkit_clicks are written by the server only.
//   * subscribers: only content.manage reads them; the consent record now
//     keeps what was shown (pre-ticked, country); leaving the list cuts the
//     row down to address, status and date (retention); nobody but a new
//     signup puts a contact back on the list.
//   * the unsubscribe and Resend-event functions: server only, each event once.
//   * newsletter_issues: content.manage writes drafts; a sent one is frozen.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_toolkit");
const as = h.as;
const server = <T>(fn: (q: Query) => Promise<T>) => as("server", "aal2", fn);

const id = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = { pub: id(1), lead: id(2), client: id(3), hidden: id(4) };
const SUB = id(11);
const ISSUE_DRAFT = id(21);
const ISSUE_SENT = id(22);

const ids = (rows: Record<string, unknown>[]) => rows.map((r) => r.id as string).sort();
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];

beforeAll(async () => {
  if (!ADMIN_URL) return;
  await h.setup();
  await h.db.query(`
    insert into public.toolkit_items (id, slug, title, kind, audience, published, category, url) values
      ('${T.pub}', 'public-one', 'Public', 'template', 'public', true, 'Sales', 'https://a.example/'),
      ('${T.lead}', 'lead-one', 'Lead', 'automation', 'lead', true, null, 'https://b.example/'),
      ('${T.client}', 'client-one', 'Client', 'tool_link', 'client', true, 'AI', 'https://c.example/'),
      ('${T.hidden}', 'retired-one', 'Retired', 'template', 'public', false, null, 'https://d.example/');
    insert into public.subscribers (id, email, source, consent_version, consented_at, consent_ip, consent_prechecked, consent_country)
      values ('${SUB}', 'reader@example.test', 'exit_offer', 'v1', now(), '203.0.113.7', true, 'US');
    insert into public.newsletter_issues (id, subject, body, status) values
      ('${ISSUE_DRAFT}', 'Draft', 'Hello', 'draft'),
      ('${ISSUE_SENT}', 'Sent', 'Hello', 'sent');
  `);
});
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("toolkit, newsletter and exit offer", () => {
  describe("toolkit items by audience", () => {
    const cases: [User, "aal1" | "aal2", string[]][] = [
      ["anon", "aal1", [T.pub]],
      ["lead", "aal1", [T.pub, T.lead]],
      ["ownerA", "aal1", [T.pub, T.lead, T.client]],
      ["memberA", "aal1", [T.pub, T.lead, T.client]],
      ["manager2", "aal2", [T.pub, T.lead, T.client, T.hidden]], // the team sees hidden ones too
      ["admin", "aal1", []],                                      // staff without two-factor: nothing
    ];
    for (const [who, aal, expected] of cases) {
      it(`${who} (${aal}) reads ${expected.length} item(s)`, async () => {
        expect(await as(who, aal, async (q) => ids(await q("select id from public.toolkit_items")))).toEqual([...expected].sort());
      });
    }

    it("only content.manage adds, edits (category too) and retires items", async () => {
      const edit = `update public.toolkit_items set category = 'Ops', published = false where id = '${T.pub}' returning id`;
      expect(await as("manager1", "aal2", (q) => q(edit))).toEqual([]);
      expect(await as("ownerA", "aal1", (q) => q(edit))).toEqual([]);
      expect(await as("admin", "aal2", (q) => q(edit))).toEqual([{ id: T.pub }]);
      const add = "insert into public.toolkit_items (slug, title, kind, category, url) values ('x', 'X', 'template', 'Ops', 'https://x.example/')";
      expect(await as("manager1", "aal2", (q) => fails(q(add)))).toMatch(/row-level security/);
      expect(await as("super1", "aal2", (q) => fails(q(add)))).toBe(false);
    });

    it("links must be https", async () => {
      const bad = "insert into public.toolkit_items (slug, title, kind, url) values ('y', 'Y', 'template', 'javascript:alert(1)')";
      expect(await as("admin", "aal2", (q) => fails(q(bad)))).toMatch(/check constraint/);
    });

    it("clicks are written by the server only, and read by the team", async () => {
      const click = `insert into public.toolkit_clicks (toolkit_item_id, page) values ('${T.pub}', 'site')`;
      expect(await as("ownerA", "aal1", (q) => fails(q(click)))).toMatch(/permission denied/);
      expect(await as("anon", "aal1", (q) => fails(q(click)))).toMatch(/permission denied/);
      expect(await server((q) => fails(q(click)))).toBe(false);
    });
  });

  describe("subscribers", () => {
    it("only content.manage (admins and superadmins, with two-factor) reads them", async () => {
      const read = (q: Query) => q("select id from public.subscribers").then(ids);
      expect(await as("admin", "aal2", read)).toEqual([SUB]);
      expect(await as("super2", "aal2", read)).toEqual([SUB]);
      expect(await as("super2", "aal1", read)).toEqual([]);
      expect(await as("manager1", "aal2", read)).toEqual([]);
      expect(await as("ownerA", "aal1", read)).toEqual([]);
      expect(await as("lead", "aal1", read)).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select id from public.subscribers")))).toMatch(/permission denied/);
    });

    it("a signup stores what was shown: wording, time, IP, pre-ticked and country", async () => {
      const row = await server(async (q) => {
        await q("select public.capture_subscribe('exit@example.test', 'exit_offer', 'v2', '198.51.100.4', false, 'DE')");
        return one(q, "select status, source, consent_version, host(consent_ip) as ip, consent_prechecked, consent_country, consented_at from public.subscribers where email = 'exit@example.test'");
      });
      expect(row).toMatchObject({ status: "subscribed", source: "exit_offer", consent_version: "v2", ip: "198.51.100.4", consent_prechecked: false, consent_country: "DE" });
      expect(row.consented_at).not.toBeNull();
      expect(await server((q) => fails(q("select public.capture_subscribe('c@example.test', 'site_footer', 'v2', null, true, 'usa')")))).toMatch(/Bad country/);
    });

    it("unsubscribing cuts the row down to address, status and date", async () => {
      const row = await server(async (q) => {
        expect((await one(q, `select public.newsletter_unsubscribe('${SUB}') as r`)).r).toBe("done");
        expect((await one(q, `select public.newsletter_unsubscribe('${SUB}') as r`)).r).toBe("already");
        return one(q, `select * from public.subscribers where id = '${SUB}'`);
      });
      expect(row).toMatchObject({ email: "reader@example.test", status: "unsubscribed", consent_version: null, consented_at: null,
        consent_ip: null, consent_prechecked: null, consent_country: null, resend_contact_id: null });
      expect(row.unsubscribed_at).not.toBeNull();
      expect(await server(async (q) => (await one(q, `select public.newsletter_unsubscribe('${id(99)}') as r`)).r)).toBe("not_found");
    });

    it("the team may mark someone unsubscribed, never put them back or touch the consent record", async () => {
      await as("admin", "aal2", async (q) => {
        expect(await q(`update public.subscribers set status = 'unsubscribed' where id = '${SUB}' returning consent_ip`)).toEqual([{ consent_ip: null }]);
        expect(await fails(q(`update public.subscribers set status = 'subscribed' where id = '${SUB}'`))).toMatch(/new signup/);
      });
      expect(await as("admin", "aal2", (q) => fails(q(`update public.subscribers set consent_version = 'fake' where id = '${SUB}'`)))).toMatch(/permission denied/);
      expect(await as("manager1", "aal2", (q) => q(`update public.subscribers set status = 'unsubscribed' where id = '${SUB}' returning id`))).toEqual([]);
    });

    it("signing up again after leaving gives a fresh consent record; bounced stays off", async () => {
      const rows = await server(async (q) => {
        await q(`select public.newsletter_unsubscribe('${SUB}')`);
        await q("select public.capture_subscribe('reader@example.test', 'toolkit', 'v3', '192.0.2.1', true, 'US')");
        await q("insert into public.subscribers (email, source, status) values ('gone@example.test', 'site_footer', 'bounced')");
        await q("select public.capture_subscribe('gone@example.test', 'exit_offer', 'v3', '192.0.2.1')");
        return q("select email, status, consent_version from public.subscribers where email in ('reader@example.test', 'gone@example.test') order by email");
      });
      expect(rows).toEqual([
        { email: "gone@example.test", status: "bounced", consent_version: null },
        { email: "reader@example.test", status: "subscribed", consent_version: "v3" },
      ]);
    });
  });

  describe("Resend events", () => {
    it("each event is processed once and takes the address off the list", async () => {
      const out = await server(async (q) => {
        const call = (eid: string, status: string | null) =>
          one(q, "select public.newsletter_resend_event($1, 'email.complained', 'Reader@Example.test', $2) as r", [eid, status]).then((r) => r.r);
        const first = await call("msg_1", "complained");
        const again = await call("msg_1", "complained");
        const later = await call("msg_2", "bounced"); // already off the list: no change
        const row = await one(q, `select status, consent_ip from public.subscribers where id = '${SUB}'`);
        return { first, again, later, row };
      });
      expect(out).toEqual({ first: "applied", again: "duplicate", later: "no_change", row: { status: "complained", consent_ip: null } });
      expect(await server((q) => fails(q("select public.newsletter_resend_event('msg_3', 'x', 'a@b.test', 'subscribed')")))).toMatch(/Bad status/);
    });

    it("browsers can run none of the new functions", async () => {
      for (const who of ["anon", "ownerA", "admin", "super1"] as User[]) {
        for (const sql of [
          `select public.newsletter_unsubscribe('${SUB}')`,
          "select public.newsletter_resend_event('m', 'email.bounced', 'a@b.test', 'bounced')",
          "select public.capture_subscribe('z@example.test', 'site_footer', 'v1', null, true, 'US')",
        ]) {
          expect(await as(who, "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
        }
      }
    });
  });

  describe("newsletter issues", () => {
    it("only content.manage reads them", async () => {
      const read = (q: Query) => q("select id from public.newsletter_issues").then(ids);
      expect(await as("admin", "aal2", read)).toEqual([ISSUE_DRAFT, ISSUE_SENT]);
      expect(await as("admin", "aal1", read)).toEqual([]);
      expect(await as("manager1", "aal2", read)).toEqual([]);
      expect(await as("ownerA", "aal1", read)).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(read(q)))).toMatch(/permission denied/);
    });

    it("drafts are written by content.manage; a sent newsletter is frozen", async () => {
      await as("super1", "aal2", async (q) => {
        expect(await q("insert into public.newsletter_issues (subject, body) values ('New', 'Body') returning status, created_by"))
          .toEqual([{ status: "draft", created_by: "10000000-0000-4000-8000-000000000008" }]);
        expect(await q(`update public.newsletter_issues set subject = 'Edited' where id = '${ISSUE_DRAFT}' returning id`)).toEqual([{ id: ISSUE_DRAFT }]);
        expect(await q(`update public.newsletter_issues set subject = 'Edited' where id = '${ISSUE_SENT}' returning id`)).toEqual([]);
        expect(await q(`delete from public.newsletter_issues where id = '${ISSUE_SENT}' returning id`)).toEqual([]);
        expect(await fails(q(`update public.newsletter_issues set status = 'sent' where id = '${ISSUE_DRAFT}'`))).toMatch(/permission denied/);
      });
      expect(await as("manager1", "aal2", (q) => fails(q("insert into public.newsletter_issues (subject, body) values ('x', 'y')")))).toMatch(/row-level security/);
    });

    it("the server records the sending", async () => {
      const row = await server(async (q) => {
        await q(`update public.newsletter_issues set status = 'sending' where id = '${ISSUE_DRAFT}' and status = 'draft'`);
        await q(`update public.newsletter_issues set status = 'sent', sent_at = now(), recipient_count = 2, sent_count = 2, failed_count = 0 where id = '${ISSUE_DRAFT}'`);
        return one(q, `select status, sent_count from public.newsletter_issues where id = '${ISSUE_DRAFT}'`);
      });
      expect(row).toEqual({ status: "sent", sent_count: 2 });
    });
  });

  it("the newsletter settings row starts with no mailing address (the owner must add it)", async () => {
    const row = await as("admin", "aal2", (q) => one(q, "select value from public.settings where key = 'newsletter'"));
    expect(row.value).toEqual({ from_address: "MioDio <news@news.miodiollc.com>", reply_to: "sales@miodiollc.com", mailing_address: "" });
  });
});
