// Stage 2 foundation: the offer catalog and the billing switches.
// Proves who can read and change offers, that quoted offers never carry a
// price, and that only a superadmin can turn sales tax on.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, fails } from "./harness";

const h = createHarness("portal_test_billing_foundation");
beforeAll(() => h.setup(), 120_000);
afterAll(() => h.teardown());

describe("offer catalog", () => {
  it("a signed-out visitor sees only active offers, and no inactive care plan", async () => {
    const rows = await h.as("anon", "aal1", (q) => q("select key from public.offers order by sort_order"));
    const keys = rows.map((r) => r.key);
    expect(keys).toContain("mcc_starter");
    expect(keys).not.toContain("care_plan"); // starts inactive until Rob sets its price
  });

  it("quoted offers (AI Fibers, custom software) carry no price", async () => {
    const rows = await h.as("anon", "aal1", (q) =>
      q("select key, list_price_cents from public.offers where pricing = 'quoted'"));
    expect(rows.map((r) => r.key).sort()).toEqual(["ai_fibers", "custom_software"]);
    for (const r of rows) expect(r.list_price_cents).toBeNull();
  });

  it("the database refuses a price on a quoted offer", async () => {
    const err = await h.as("server", "aal1", (q) => fails(
      q("update public.offers set list_price_cents = 100 where key = 'ai_fibers'")));
    expect(err).toMatch(/offers_price_matches_pricing/);
  });

  it("only a superadmin (with two-factor) changes a price", async () => {
    const admin = await h.as("admin", "aal2", (q) =>
      q("update public.offers set list_price_cents = 1 where key = 'mcc_full' returning id"));
    expect(admin).toHaveLength(0);
    const owner = await h.as("ownerA", "aal1", (q) =>
      q("update public.offers set list_price_cents = 1 where key = 'mcc_full' returning id"));
    expect(owner).toHaveLength(0);
    const superNo2fa = await h.as("super1", "aal1", (q) =>
      q("update public.offers set list_price_cents = 1 where key = 'mcc_full' returning id"));
    expect(superNo2fa).toHaveLength(0);
    const sup = await h.as("super1", "aal2", (q) =>
      q("update public.offers set list_price_cents = 1 where key = 'mcc_full' returning id"));
    expect(sup).toHaveLength(1);
  });
});

describe("billing switches", () => {
  it("sales tax starts off", async () => {
    const [row] = await h.as("server", "aal1", (q) =>
      q("select value from public.settings where key = 'sales_tax_enabled'"));
    expect(row.value).toBe(false);
  });

  it("an admin cannot turn sales tax on; a superadmin can", async () => {
    const err = await h.as("admin", "aal2", (q) => fails(
      q("update public.settings set value = 'true' where key = 'sales_tax_enabled'")));
    expect(err).toMatch(/Only a superadmin/);
    const ok = await h.as("super1", "aal2", (q) =>
      q("update public.settings set value = 'true' where key = 'sales_tax_enabled' returning key"));
    expect(ok).toHaveLength(1);
  });

  it("an admin can still change ordinary settings", async () => {
    const ok = await h.as("admin", "aal2", (q) =>
      q(`update public.settings set value = value where key = 'approval_reminders' returning key`));
    expect(ok).toHaveLength(1);
  });

  it("a client cannot set their own Stripe customer id", async () => {
    const err = await h.as("ownerA", "aal1", (q) => fails(
      q("update public.organizations set stripe_customer_id = 'cus_x'")));
    expect(err).toMatch(/permission denied/);
  });
});
