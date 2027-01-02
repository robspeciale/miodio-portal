// Database tests for migration 20261208000700_audit_privacy_and_ip.sql:
//   1. Row-change audit entries keep the changed column names and only the
//      values that are not personal or free text ("[redacted]" otherwise).
//   2. The client IP address is recorded with its source, and only our own
//      server's signed header is believed over Supabase's edge address.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, type Query } from "./harness";
import { CLIENT_IP_HEADER, signClientIp } from "../../src/lib/supabase/client-ip";

const h = createHarness("portal_test_fixes");
const as = h.as;

// Fixed ids for the sample rows.
const id = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P = id(1); // project of client A
const T = id(2); // thread of client A
const ITEM = id(3); // approval item of client A, waiting on version 1
const V1 = id(4);
const SUB = id(5); // a newsletter subscriber

// The made-up personal details we must never find in the audit log.
const EMAIL = "jane.reader@example.test";
const CONSENT_IP = "198.51.100.23";
const MESSAGE = "My private phone is 555-0100, call me after six";
const NOTE = "Please swap the photo of my kids";

// The signing key shared by our server and the database (test value only).
const KEY = "test-key-0123456789abcdef0123456789abcdef";

const seed = `
  insert into public.projects (id, org_id, name, status) values ('${P}', '${ORG.A}', 'Website A', 'in_progress');
  insert into public.threads (id, org_id, subject, created_by) values ('${T}', '${ORG.A}', 'Launch', '${U.ownerA}');
  insert into public.approval_items (id, org_id, title, status, current_version, created_by)
    values ('${ITEM}', '${ORG.A}', 'Home page copy', 'waiting', 1, '${U.manager1}');
  insert into public.approval_versions (id, org_id, item_id, version, content) values ('${V1}', '${ORG.A}', '${ITEM}', 1, 'Welcome');
  insert into public.subscribers (id, email, source, consent_version, consented_at, consent_ip)
    values ('${SUB}', '${EMAIL}', 'live_plan', 'newsletter-v1', now(), '${CONSENT_IP}');
  insert into vault.decrypted_secrets (name, decrypted_secret) values ('portal_client_ip_key', '${KEY}');
`;

type Entry = { action: string; details: { changed: string[]; old: Record<string, unknown> | null; new: Record<string, unknown> | null }; [k: string]: unknown };

// The audit entries written in this transaction (they all carry its start
// time), read back as the database owner.
async function entries(q: Query, action?: string): Promise<Entry[]> {
  await q("reset role");
  const rows = await q(
    `select action, summary, details, host(ip) as ip, ip_source, details::text || summary as text
       from public.audit_log where at = now() ${action ? "and action = $1" : ""} order by id`,
    action ? [action] : [],
  );
  return rows as Entry[];
}

describe.skipIf(!ADMIN_URL)("audit log privacy and client IP", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("row changes keep column names, not personal data", () => {
    it("a new subscriber leaves no email or IP in the audit log", async () => {
      const [e] = await as("server", "aal1", async (q) => {
        await q(`insert into public.subscribers (email, source, consent_version, consented_at, consent_ip)
                 values ('new.${EMAIL}', 'site_footer', 'newsletter-v1', now(), '${CONSENT_IP}')`);
        return entries(q, "subscribers.insert");
      });
      expect(e.text).not.toContain(EMAIL);
      expect(e.text).not.toContain(CONSENT_IP);
      // Changed columns: every column that got a value (resend_contact_id and
      // unsubscribed_at stayed empty), in the table's own order.
      expect(e.details.changed).toEqual(["id", "email", "source", "status", "consent_version", "consented_at", "consent_ip", "created_at"]);
      expect(e.details.old).toBeNull();
      expect(e.details.new).toMatchObject({ email: "[redacted]", consent_ip: "[redacted]", status: "subscribed", source: "site_footer" });
    });

    // Unsubscribing also cuts the row down to address, status and date (the
    // retention rule, trigger in 20261212107000): the consent proof goes.
    it("unsubscribing shows the status change and the consent proof being wiped", async () => {
      const [e] = await as("super1", "aal2", async (q) => {
        await q(`update public.subscribers set status = 'unsubscribed', unsubscribed_at = now() where id = '${SUB}'`);
        return entries(q, "subscribers.update");
      });
      expect(e.details.changed).toEqual(["status", "consent_version", "consented_at", "consent_ip", "unsubscribed_at"]);
      expect(e.details.old).toMatchObject({ status: "subscribed", unsubscribed_at: null, consent_ip: "[redacted]" });
      expect(e.details.new).toMatchObject({ status: "unsubscribed", consent_version: null, consent_ip: null });
      expect(e.text).not.toContain(EMAIL);
      expect(e.text).not.toContain(CONSENT_IP);
    });

    it("deleting a subscriber (retention) records the removal without the address", async () => {
      const [e] = await as("server", "aal1", async (q) => {
        await q("reset role");   // the retention job runs as the database owner
        await q(`delete from public.subscribers where id = '${SUB}'`);
        return entries(q, "subscribers.delete");
      });
      expect(e.details.new).toBeNull();
      expect(e.details.old).toMatchObject({ id: SUB, email: "[redacted]", consent_ip: "[redacted]" });
      expect(e.text).not.toContain(EMAIL);
    });

    it("a lead's booking keeps the attendee's name and email out", async () => {
      const [e] = await as("server", "aal1", async (q) => {
        await q(`insert into public.bookings (org_id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email)
                 values ('${ORG.L}', 'clarity_remote', 'cal-1', now(), now() + interval '1 hour', 'Jane Reader', '${EMAIL}')`);
        return entries(q, "bookings.insert");
      });
      expect(e.details.new).toMatchObject({ org_id: ORG.L, status: "held", attendee_name: "[redacted]", attendee_email: "[redacted]" });
      expect(e.text).not.toContain(EMAIL);
      expect(e.text).not.toContain("Jane Reader");
    });

    it("a project status change still shows the old and new status", async () => {
      const [e] = await as("manager1", "aal2", async (q) => {
        await q(`update public.projects set status = 'live' where id = '${P}'`);
        return entries(q, "projects.update");
      });
      expect(e.summary).toBe("Update on projects");
      expect(e.details).toEqual({ changed: ["status"], old: { status: "in_progress" }, new: { status: "live" } });
    });

    it("a renamed project shows that the name changed, not the names", async () => {
      const [e] = await as("manager1", "aal2", async (q) => {
        await q(`update public.projects set name = 'Secret relaunch' where id = '${P}'`);
        return entries(q, "projects.update");
      });
      expect(e.details).toEqual({ changed: ["name"], old: { name: "[redacted]" }, new: { name: "[redacted]" } });
    });

    it("a message leaves no message text, but its ids and flags stay readable", async () => {
      const [e] = await as("ownerA", "aal1", async (q) => {
        await q(`insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T}', '${MESSAGE}')`);
        return entries(q, "messages.insert");
      });
      expect(e.text).not.toContain("555-0100");
      expect(e.details.changed).toEqual(["id", "org_id", "thread_id", "author_id", "kind", "body", "attachment_ids", "is_internal_note", "created_at"]);
      expect(e.details.new).toMatchObject({
        org_id: ORG.A, thread_id: T, author_id: U.ownerA, kind: "client", body: "[redacted]", attachment_ids: [],
        is_internal_note: false,   // a flag, even though its name contains "note"
      });
    });

    it("an approval decision keeps the client's note, IP and device out of the audit log", async () => {
      const headers = { "x-forwarded-for": "203.0.113.7", "user-agent": "TestBrowser/1.0" };
      const all = await as("memberA", "aal1", async (q) => {
        await q(`select public.decide_approval('${ITEM}', 'changes_requested', '${NOTE}')`);
        return entries(q);
      }, undefined, headers);
      const row = all.find((e) => e.action === "approval_decisions.insert")!;
      const decide = all.find((e) => e.action === "approvals.decide")!;
      for (const e of all) expect(e.text).not.toContain("photo of my kids");
      expect(row.details.new).toMatchObject({
        decision: "changes_requested", note: "[redacted]", ip: "[redacted]", user_agent: "[redacted]",
      });
      // The function's own entry: decision facts only; summary format unchanged.
      expect(Object.keys(decide.details).sort()).toEqual(["decision", "decision_id", "version"]);
      expect(decide.summary).toBe("Requested changes: Home page copy");
    });

    it("server events: personal-looking details are hidden, a reason is kept", async () => {
      const [e] = await as("server", "aal1", async (q) => {
        await q(`select public.log_audit_event('auth.sign_in_failed', null, null, null, 'Failed sign-in',
                   '{"email": "${EMAIL}", "ip": "${CONSENT_IP}", "reason": "wrong code", "attempts": 3}')`);
        return entries(q, "auth.sign_in_failed");
      });
      expect(e.details).toEqual({ email: "[redacted]", ip: "[redacted]", reason: "wrong code", attempts: 3 });
    });

    it("every text-like column of every table is either hidden or known to be safe", async () => {
      // Columns that hold no personal or free-text data: ids written as text,
      // fixed lists (status, kind, role...), team settings and toolkit content.
      // A new table must add its columns here or to private.audit_redacted_columns.
      const SAFE = new Set([
        "countersignatures.authorization_version",
        "audit_log.*", "permissions.key", "permissions.description", "role_permissions.role", "role_permissions.permission_key",
        "org_members.status", "permission_overrides.permission_key", "projects.status", "project_milestones.status",
        "files.mime_type", "files.sha256", "approval_items.type", "approval_items.status", "approval_decisions.decision",
        "threads.status", "messages.kind", "messages.attachment_ids",
        // 20270102100000: which wording of the AI notice was agreed to, like "2027-01-02-en"
        "ai_notice_agreements.version", "intake_sessions.ai_notice_version",
        "intake_sessions.status", "intake_sessions.budget_currency", "live_plans.picks", "lead_briefs.model",
        "lead_briefs.prompt_version", "pipeline_stages.key", "pipeline_stages.name", "pipeline_stages.outcome",
        "deals.kind", "deals.value_kind", "deals.currency", "deals.source", "crm_activities.kind",
        "subscribers.source", "subscribers.status", "subscribers.consent_version", "subscribers.resend_contact_id",
        "calculator_results.currency", "toolkit_items.slug", "toolkit_items.title", "toolkit_items.summary",
        "toolkit_items.kind", "toolkit_items.url", "toolkit_items.affiliate_url", "toolkit_items.audience",
        // 20261212107000 toolkit and newsletter: the team's own content and fixed lists
        "toolkit_items.category", "newsletter_issues.subject", "newsletter_issues.body", "newsletter_issues.status",
        "bookings.booking_type", "bookings.cal_event_type_id", "bookings.status",
        "bookings.stripe_checkout_session_id", "settings.key", "settings.value", "settings.description",
        "impersonation_sessions.reason",   // the staff member's own justification, kept on purpose
        // 20261208000800 vault and run logging: fixed lists, and the run id an automation
        // sends (letters, digits and . _ : - only). A reveal reason is the team member's
        // own justification, kept on purpose like a view-as reason.
        "vault_items.type", "vault_access_log.action", "vault_access_log.reason",
        "automations.status", "automation_runs.result", "automation_runs.external_id",
        // 20261208000900 invitations and notifications: fixed lists and provider ids
        "invitations.sent_via", "notifications.kind", "notification_preferences.kind",
        "notification_deliveries.channel", "notification_deliveries.status", "notification_deliveries.provider",
        "notification_deliveries.provider_message_id", "sms_consents.event", "sms_consents.source",
        "sms_consents.wording_version", "user_settings.language", "user_settings.theme",
        // 20261212100000 stage 2 billing foundation: the public catalog and Stripe ids
        "offers.key", "offers.name", "offers.offer_type", "offers.pricing", "offers.billing_interval",
        "offers.stripe_product_id", "offers.stripe_price_id", "offers.tax_code",
        "organizations.stripe_customer_id",
        // 20261214110000 care plan card price: a Stripe price id
        "offers.stripe_card_price_id", "subscriptions.pay_method",
        // 20261212100100 billing tables: fixed lists, the USD currency code, Stripe ids and
        // the invoice number Stripe prints. Free text (descriptions, notes, failure reasons,
        // invoice links, card last4) is in private.audit_redacted_columns instead.
        "invoices.stripe_invoice_id", "invoices.stripe_customer_id", "invoices.number", "invoices.kind",
        "invoices.status", "invoices.currency", "invoice_items.stripe_line_id",
        "payments.kind", "payments.status", "payments.method", "payments.currency",
        "payments.stripe_payment_intent_id", "payments.stripe_charge_id", "payments.stripe_refund_id",
        "payments.stripe_dispute_id", "payments.stripe_event_id",
        "subscriptions.stripe_subscription_id", "subscriptions.stripe_price_id", "subscriptions.status",
        "payment_methods.stripe_payment_method_id", "payment_methods.type", "payment_methods.brand",
        "credits.kind", "credits.currency", "credits.status",
        // 20261212101000 quotes and agreements: fixed lists, keys, template titles and fingerprints
        "offers.contract_template_key", "contract_templates.key", "contract_templates.title",
        "contract_templates.status", "quotes.status", "quotes.source", "quotes.currency",
        "quotes.contract_template_key",
        // 20261213131000 proposal access: the trail's fixed list of events
        "proposal_events.event", "countersignatures.sha256", "proposal_sessions.consent_version", "signatures.typed_style", "signatures.checks",
    "seal_keys.cert_sha256", "contract_seals.cert_sha256", "contract_seals.timestamp_authority",
      "proposal_payments.part", "proposal_payments.method", "proposal_payments.status", "proposal_payment_requests.status", "proposal_payment_requests.label",
      "proposal_payments.stripe_checkout_session_id", "proposal_payments.stripe_payment_intent_id", "quote_items.pricing",
      // 20261215150000 MCC bots: the team's standard list, and a fixed list.
      "standard_bots.name", "standard_bots.description", "quote_bots.source", "contracts.template_key", "contracts.title",
        "contracts.sha256", "contracts.status", "signatures.method", "signatures.consent_version",
        "signatures.contract_sha256", "signatures.ip_source", "signature_events.event",
        "signature_events.consent_version", "signature_events.ip_source",
        // 20261212102000 AI foundation: fixed lists, model names and ids, and the
        // alert points. (ai_prompts.body is hidden by the name rule.)
        "ai_cap_events.event", "ai_conversations.job", "ai_conversations.outcome", "ai_monthly_spend.events",
        "ai_prompts.key", "ai_settings.alert_percents", "ai_usage.job", "llm_assignments.job",
        "llm_models.api_model_id", "llm_models.name", "llm_models.provider",
        // 20261227220000 AI companies: public company names and web addresses, never a key.
        "llm_companies.provider", "llm_companies.name", "llm_companies.base_url", "llm_companies.keys_url",
        // 20261212104000 AI assistant: the fixed list of handoff reasons. (The summary
        // and messages.ai_sources are in private.audit_redacted_columns.)
        "ai_handoffs.reason",
        // 20261212105000 intake chat: the chat's mode is a fixed list ('ai' or 'scripted').
        // (lead_brief_notes.body is in private.audit_redacted_columns.)
        "intake_sessions.chat_mode",
        // 20261212110000 value reports: the zone a report's month was counted in, such as
        // America/New_York (a company's, not a person's). by_automation is redacted.
        "value_reports.time_zone",
        // 20261212106000 new work: fixed lists. (The interview and the draft scope are
        // in private.audit_redacted_columns.)
        "new_work_requests.status", "new_work_requests.mode",
        // 20261212108000 help center: public help page names, titles, a language code and
        // a fixed audience list. (The page text and its search index are hidden.)
        "help_articles.slug", "help_articles.language", "help_articles.audience", "help_articles.title",
        // 20261212109000 referrals: fixed lists and the public referral codes. (Names, emails,
        // notes, decline reasons, brand names, first names and pages are in
        // private.audit_redacted_columns.)
        "referrers.type", "referrers.status", "referrers.reward_form", "referral_codes.code",
        "reward_rules.scope", "reward_rules.duration", "reward_rates.kind", "referral_claims.status",
        "referrals.attribution", "referrals.status", "referrals.held_reason", "reward_earnings.rate_kind",
        "reward_earnings.status", "reward_earnings.form", "reward_earnings.reversal_reason",
        // 20261213102000 AI results: fixed lists, a split test's side, an md5 fingerprint and a
        // practice set's name (the team's own label). The practice messages are redacted.
        "ai_experiments.job", "ai_experiments.outcome", "ai_experiments.status", "ai_conversations.arm",
        "ai_conversations.draft_fingerprint", "ai_practice_sets.name", "ai_practice_sets.job",
        // 20261213104000 data retention: fixed lists, counts and short error codes, a hold's
        // reason (the superadmin's own justification, kept on purpose like a view-as reason)
        // and storage paths (ids only). (A notice's company name is redacted.)
        "retention_settings.class", "retention_holds.reason", "retention_notices.class", "retention_notices.status",
        "retention_notices.counts", "retention_notices.pending_user_ids", "retention_runs.trigger", "retention_runs.status", "retention_runs.counts",
        "retention_runs.errors", "data_exports.status", "data_exports.storage_path",
        // 20261213105000 partners and payouts: fixed lists, terms versions, Stripe ids and
        // failure codes. (Applicant details, invite emails, hold reasons and every W-9 field
        // but its fixed lists are in private.audit_redacted_columns; the tax ID itself is
        // only ever stored sealed, in a private table.)
        "referrers.payout_method", "referrers.stripe_recipient_id", "referrers.recipient_status",
        "referrers.terms_version", "partner_applications.source", "partner_applications.terms_version",
        "partner_applications.status", "payouts.method", "payouts.status", "payouts.approval_reasons",
        "payouts.stripe_payout_id", "payouts.failure_reason", "referrer_tax_forms.tax_classification",
        "referrer_tax_forms.tin_type", "referrer_tax_forms.form_version", "referrer_tax_forms.signed_ip_source",
        "referrer_tax_forms.status",
        // 20261213106000 translations: the team's own screen texts (no personal data), their
        // English source, keys, fixed lists, language codes and SHA-256 hashes of English text.
        "ui_translations.language", "ui_translations.key", "ui_translations.text", "ui_translations.source_text",
        "ui_translations.source_hash", "ui_translations.status", "help_articles.source_hash",
        // 20270102120000 orders: fixed lists, catalog names with prices, and our own words next
        // to the checkbox. (The buyer, their address and what they typed are redacted.)
        "offers.order_group", "orders.channel", "orders.kind", "orders.lines", "orders.reasons", "orders.bots", "orders.price_list_version", "order_progress.preview_url", "order_progress.refunds",
        "offers.order_spec", "quote_items.price_items", "quotes.confirmations", "quotes.sign_note",
        // 20270102140000 session orders: fixed lists, catalog names with prices, our own words next
        // to the checkbox and a Stripe id. (The buyer and their answers are redacted.)
        // 20270102154000 care plan agreements: fixed lists, the words MioDio showed, Stripe's ids
        "care_plan_agreements.status", "care_plan_agreements.method", "care_plan_agreements.disclosure", "care_plan_agreements.stripe_subscription_id",
        "bank_authorizations.subject", "bank_authorizations.words", "bank_authorizations.stripe_payment_intent_id", "bank_authorizations.stripe_mandate_id",
        "session_orders.channel", "session_orders.status", "session_orders.method", "session_orders.place",
        "session_orders.time_zone", "session_orders.lines", "session_orders.terms", "session_orders.stripe_checkout_session_id",
      ]);
      const cols = (await h.db.query(`
        select c.table_name || '.' || c.column_name as col
          from information_schema.columns c
          join information_schema.tables t using (table_schema, table_name)
         where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
           and c.data_type in ('text', 'character varying', 'jsonb', 'json', 'inet', 'ARRAY', 'int8range', 'USER-DEFINED')
           and c.udt_name not in ('org_status', 'client_role', 'staff_role', 'override_effect')
           and not private.audit_column_redacted(c.table_name, c.column_name)
         order by 1`)).rows.map((r) => r.col as string);
      expect(cols.filter((c) => !SAFE.has(c) && !SAFE.has(c.split(".")[0] + ".*"))).toEqual([]);
    });
  });

  describe("the client IP address and where it came from", () => {
    // Records one audit entry with these request headers, as Member A.
    const record = (headers: Record<string, string>, setup?: string) =>
      as("memberA", "aal1", async (q) => {
        await q(`insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T}', 'hi')`);
        const [e] = await entries(q, "messages.insert");
        return { ip: e.ip, source: e.ip_source };
      }, setup, headers);
    const signed = (ip: string, user: string | null = U.memberA, nowMs = Date.now(), key = KEY) =>
      ({ [CLIENT_IP_HEADER]: signClientIp(ip, user, key, nowMs) });

    it("a forged x-forwarded-for loses to the address Supabase's edge saw", async () => {
      // Supabase's edge adds the real address after whatever the browser sent.
      expect(await record({ "x-forwarded-for": "6.6.6.6, 198.51.100.9", "cf-connecting-ip": "198.51.100.9" }))
        .toEqual({ ip: "198.51.100.9", source: "edge" });
    });

    it("with only x-forwarded-for the address is marked as reported", async () => {
      expect(await record({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })).toEqual({ ip: "203.0.113.7", source: "reported" });
      expect(await record({})).toEqual({ ip: null, source: null });
      expect(await record({ "x-forwarded-for": "not-an-ip" })).toEqual({ ip: null, source: null });
    });

    it("our server's signed address wins, for IPv4 and IPv6", async () => {
      const edge = { "cf-connecting-ip": "76.76.21.21" };   // Vercel's address
      expect(await record({ ...edge, ...signed("192.0.2.44") })).toEqual({ ip: "192.0.2.44", source: "portal_signed" });
      expect(await record({ ...edge, ...signed("2001:db8::7") })).toEqual({ ip: "2001:db8::7", source: "portal_signed" });
    });

    it("a signed address is ignored when forged, changed, stale, for someone else, or with no key set", async () => {
      const edge = { "cf-connecting-ip": "76.76.21.21" };
      const fallback = { ip: "76.76.21.21", source: "edge" };
      // Signed with a key the browser made up.
      expect(await record({ ...edge, ...signed("192.0.2.44", U.memberA, Date.now(), "a-key-the-browser-made-up-1234567890") })).toEqual(fallback);
      // A real signature, with the address changed afterwards.
      const changed = signed("192.0.2.44")[CLIENT_IP_HEADER].replace("192.0.2.44", "192.0.2.45");
      expect(await record({ ...edge, [CLIENT_IP_HEADER]: changed })).toEqual(fallback);
      // Signed ten minutes ago.
      expect(await record({ ...edge, ...signed("192.0.2.44", U.memberA, Date.now() - 600_000) })).toEqual(fallback);
      // Signed for another user (a header copied from someone else's request).
      expect(await record({ ...edge, ...signed("192.0.2.44", U.ownerA) })).toEqual(fallback);
      // No key stored in Vault.
      expect(await record({ ...edge, ...signed("192.0.2.44") }, "delete from vault.decrypted_secrets")).toEqual(fallback);
    });

    it("an approval decision stores the address and its source", async () => {
      const row = await as("memberA", "aal1", async (q) => {
        await q(`select public.decide_approval('${ITEM}', 'approved')`);
        return (await q(`select host(ip) as ip, ip_source from public.approval_decisions where item_id = '${ITEM}'`))[0];
      }, undefined, { "x-forwarded-for": "6.6.6.6", "cf-connecting-ip": "76.76.21.21", ...signed("192.0.2.44") });
      expect(row).toEqual({ ip: "192.0.2.44", ip_source: "portal_signed" });
    });
  });
});
