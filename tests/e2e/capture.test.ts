// End-to-end proof of the public capture routes and the Cal.com webhook,
// against the real running portal and a full local Supabase (database,
// sign-in, data API and the Mailpit test mailbox). No browser is needed:
// the marketing site's calls are plain HTTP posts, made here with fetch.
//
// What it proves:
//   * newsletter signup saves the contact with its consent record (IP included);
//   * CORS refuses other sites, and bad input gets a generic 400 / 415;
//   * the calculator result is saved, with the newsletter box honored;
//   * "email me my plan" saves the email on the chat and sends the "set up
//     your account" email; its link creates the free lead account (company
//     marked lead, chat and plan linked, deal in the CRM);
//   * a signed Cal.com booking for that lead is held, linked and noted on the
//     deal; a bad signature is refused; a repeat changes nothing; a
//     cancellation releases the hold;
//   * a Strategy Session from someone with no account emails them a link,
//     and following it creates their lead account with the booking linked.
//
// Skipped unless E2E_SUPABASE_URL is set. To run it (see auth-flow.test.ts):
//   .env.local must also hold TURNSTILE_SECRET_KEY (Cloudflare's always-pass
//   test secret 1x0000000000000000000000000000000AA, since `next start` runs
//   as production), CALCOM_WEBHOOK_SECRET and
//   CALCOM_EVENT_TYPES=9001=clarity_remote,9002=kickoff (CI writes these).
import { createHmac, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.E2E_SUPABASE_URL;
const APP = process.env.E2E_APP_URL ?? "http://localhost:3000";
const DB_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://127.0.0.1:54324";
const CAL_SECRET = process.env.CALCOM_WEBHOOK_SECRET ?? "";
// The token Cloudflare's test widget produces; the test secret accepts it.
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const CONSENT = "2026-12-v1";

// The newest email to an address, from Mailpit's API.
async function latestEmailHtml(to: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages } = (await res.json()) as { messages: { ID: string }[] };
    if (messages?.length) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${messages[0].ID}`)).json()) as { HTML: string };
      return msg.HTML;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No email arrived for ${to}`);
}
const firstLink = (html: string) => (html.match(/href="([^"]+)"/)?.[1] ?? "").replaceAll("&amp;", "&");

describe.skipIf(!SUPABASE_URL)("public capture routes, end to end", () => {
  const run = Date.now();
  const subscriber = `e2e-sub-${run}@example.test`;
  const calcEmail = `e2e-calc-${run}@example.test`;
  const planEmail = `e2e-plan-${run}@example.test`;
  const walkIn = `e2e-walkin-${run}@example.test`;
  const sessionId = randomUUID();
  const planId = randomUUID();
  let admin: ReturnType<typeof createClient>;
  let db: Client;
  let ipCount = 0;

  // Each call comes from its own made-up address (RFC 5737 documentation
  // range), so the per-IP limits never trip between tests. The portal is not
  // behind Vercel here, so it reads x-real-ip as sent.
  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${APP}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": `203.0.113.${++ipCount}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null, headers: res.headers };
  }

  // Sends a Cal.com delivery signed like Cal.com signs it.
  function calcom(triggerEvent: string, payload: Record<string, unknown>, secret = CAL_SECRET) {
    const raw = JSON.stringify({ triggerEvent, createdAt: new Date().toISOString(), payload });
    return post("/api/webhooks/calcom", raw, { "x-cal-signature-256": createHmac("sha256", secret).update(raw).digest("hex") });
  }
  const clarity = (uid: string, email: string) => ({
    uid, eventTypeId: 9001, type: "clarity-session",
    startTime: "2026-12-20T15:00:00.000Z", endTime: "2026-12-20T16:00:00.000Z",
    attendees: [{ name: "Walk In", email, timeZone: "America/New_York" }],
    organizer: { name: "Nobody on the team", email: "outside@example.test" }, status: "PENDING",
  });

  // Follows the emailed "set up your account" link on the app under test
  // (the template links to SiteURL) and returns where the portal sent us.
  async function followAccountLink(email: string) {
    const link = new URL(firstLink(await latestEmailHtml(email)));
    expect(link.pathname).toBe("/auth/callback");
    const res = await fetch(`${APP}${link.pathname}${link.search}`, { redirect: "manual" });
    return new URL(res.headers.get("location") ?? "", APP).pathname;
  }
  const leadOrgFor = async (email: string) =>
    (
      await db.query(
        `select o.id, o.status from public.organizations o join public.org_members m on m.org_id = o.id
           join auth.users u on u.id = m.user_id where u.email = $1 and m.role = 'owner'`,
        [email],
      )
    ).rows[0] as { id: string; status: string } | undefined;

  beforeAll(async () => {
    admin = createClient(SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
    db = new Client({ connectionString: DB_URL });
    await db.connect();
    // A finished site chat with its Live plan (the AI chat that writes these is stage 2).
    await db.query("insert into public.intake_sessions (id, status) values ($1, 'in_progress')", [sessionId]);
    await db.query(
      `insert into public.live_plans (id, intake_session_id, recommendations)
       values ($1, $2, '[{"offer":"ai_fibers","reason":"You want it built for you"}]')`,
      [planId, sessionId],
    );
  }, 30_000);

  afterAll(async () => {
    // Best-effort cleanup: the companies (their deals, bookings, chats and
    // memberships go with them), stray rows, then the accounts.
    const emails = [subscriber, calcEmail, planEmail, walkIn];
    await db?.query(
      `delete from public.organizations where id in (select m.org_id from public.org_members m
         join auth.users u on u.id = m.user_id where u.email = any($1))`, [emails]).catch(() => {});
    await db?.query("delete from public.bookings where attendee_email = any($1)", [emails]).catch(() => {});
    await db?.query("delete from public.intake_sessions where id = $1", [sessionId]).catch(() => {});
    await db?.query("delete from public.calculator_results where email = any($1)", [emails]).catch(() => {});
    await db?.query("delete from public.subscribers where email = any($1)", [emails]).catch(() => {});
    const users = (await db?.query("select id from auth.users where email = any($1)", [emails]).catch(() => null))?.rows ?? [];
    for (const { id } of users) await admin?.auth.admin.deleteUser(id).catch(() => {});
    await db?.end();
  });

  it("newsletter signup saves the contact with its consent record", async () => {
    const res = await post("/api/capture/subscribe", { email: subscriber, consent: true, consentVersion: CONSENT, turnstileToken: TOKEN });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    const ip = `203.0.113.${ipCount}`;
    const { rows } = await db.query(
      "select status, source, consent_version, host(consent_ip) as ip, consented_at from public.subscribers where email = $1", [subscriber]);
    expect(rows).toEqual([{ status: "subscribed", source: "site_footer", consent_version: CONSENT, ip, consented_at: expect.any(Date) }]);

    // Again: still "ok" (the form never says "already subscribed"), still one row.
    expect((await post("/api/capture/subscribe", { email: subscriber, consent: true, consentVersion: CONSENT, turnstileToken: TOKEN })).status).toBe(200);
    expect((await db.query("select 1 from public.subscribers where email = $1", [subscriber])).rows).toHaveLength(1);
  });

  it("answers only the marketing site, and refuses bad input with generic errors", async () => {
    const pre = await fetch(`${APP}/api/capture/subscribe`, {
      method: "OPTIONS",
      headers: { origin: "https://miodiollc.com", "access-control-request-method": "POST" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("https://miodiollc.com");

    const ok = { email: subscriber, consent: true, consentVersion: CONSENT, turnstileToken: TOKEN };
    expect(await post("/api/capture/subscribe", ok, { origin: "https://evil.example" })).toMatchObject({
      status: 403, body: { ok: false, error: "forbidden_origin" },
    });
    expect(await post("/api/capture/subscribe", { ...ok, consent: false })).toMatchObject({
      status: 400, body: { ok: false, error: "invalid_request" },
    });
    expect((await post("/api/capture/subscribe", "email=x", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await post("/api/capture/subscribe", { ...ok, email: "x".repeat(5000) })).status).toBe(413);
  });

  it("saves a calculator result and honors the newsletter box", async () => {
    const res = await post("/api/capture/calculator", {
      email: calcEmail, inputs: { hoursPerWeek: 6, people: 3 }, annualCostCents: 2340000,
      newsletter: true, consentVersion: CONSENT, turnstileToken: TOKEN,
    });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    const { rows } = await db.query(
      "select inputs, annual_cost_cents::int as cost, hourly_rate_cents::int as rate, org_id from public.calculator_results where email = $1", [calcEmail]);
    expect(rows).toEqual([{ inputs: { hoursPerWeek: 6, people: 3 }, cost: 2340000, rate: 7500, org_id: null }]);
    expect((await db.query("select source from public.subscribers where email = $1", [calcEmail])).rows).toEqual([{ source: "calculator" }]);
  });

  it("'email me my plan' emails a set-up link that creates the free lead account", async () => {
    expect((await post("/api/capture/plan", { email: planEmail, livePlanId: randomUUID(), turnstileToken: TOKEN })).status).toBe(404);
    const res = await post("/api/capture/plan", { email: planEmail, livePlanId: planId, turnstileToken: TOKEN });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    expect((await db.query("select email, status from public.intake_sessions where id = $1", [sessionId])).rows).toEqual([
      { email: planEmail, status: "finished" },
    ]);

    // The visitor clicks the link: signed in, asked for a password, and the account exists.
    expect(await followAccountLink(planEmail)).toBe("/auth/set-password");
    const org = await leadOrgFor(planEmail);
    expect(org?.status).toBe("lead");
    expect((await db.query("select org_id from public.intake_sessions where id = $1", [sessionId])).rows[0].org_id).toBe(org!.id);
    expect((await db.query("select org_id from public.live_plans where id = $1", [planId])).rows[0].org_id).toBe(org!.id);
    const deal = await db.query(
      `select s.key, d.source from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1`, [org!.id]);
    expect(deal.rows).toEqual([{ key: "new_lead", source: "site_chat" }]);
  }, 30_000);

  it("a signed Cal.com booking for that lead is held, linked and noted; repeats and bad signatures change nothing", async () => {
    const org = (await leadOrgFor(planEmail))!;
    const uid = `e2e-${run}-1`;
    expect((await calcom("BOOKING_REQUESTED", clarity(uid, planEmail), "wrong-secret")).status).toBe(401);
    expect((await db.query("select 1 from public.bookings where cal_booking_uid = $1", [uid])).rows).toEqual([]);

    expect(await calcom("BOOKING_REQUESTED", clarity(uid, planEmail))).toMatchObject({ status: 200, body: { ok: true } });
    expect((await calcom("BOOKING_REQUESTED", clarity(uid, planEmail))).status).toBe(200); // delivered twice
    expect((await db.query("select org_id, status from public.bookings where cal_booking_uid = $1", [uid])).rows).toEqual([
      { org_id: org.id, status: "held" },
    ]);
    const notes = await db.query("select body from public.crm_activities where org_id = $1 and body like 'Strategy Session requested%'", [org.id]);
    expect(notes.rows).toHaveLength(1);
    expect((await db.query(
      "select s.key from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1", [org.id])).rows).toEqual([
      { key: "session_booked" },
    ]);

    expect((await calcom("BOOKING_CANCELLED", { uid })).status).toBe(200);
    expect((await db.query("select status from public.bookings where cal_booking_uid = $1", [uid])).rows).toEqual([{ status: "released" }]);
  }, 30_000);

  it("a Strategy Session from someone with no account emails them a link that creates their lead account", async () => {
    const uid = `e2e-${run}-2`;
    expect((await calcom("BOOKING_CREATED", clarity(uid, walkIn))).status).toBe(200);
    expect((await db.query("select org_id, status from public.bookings where cal_booking_uid = $1", [uid])).rows).toEqual([
      { org_id: null, status: "held" },
    ]);
    expect(await followAccountLink(walkIn)).toBe("/auth/set-password");
    const org = (await leadOrgFor(walkIn))!;
    expect(org.status).toBe("lead");
    expect((await db.query("select org_id from public.bookings where cal_booking_uid = $1", [uid])).rows[0].org_id).toBe(org.id);
    expect((await db.query(
      "select s.key from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1", [org.id])).rows).toEqual([
      { key: "session_booked" },
    ]);
  }, 30_000);
});
