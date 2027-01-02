// The billing doors: the hold job (GET /api/jobs/release-holds) runs only
// for Vercel Cron and only once Stripe is set up; the Stripe webhook route
// answers 503 until it is set up; and the Cal.com client confirms and
// declines bookings with the right address and headers (fetch faked).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { releaseExpiredHolds } = vi.hoisted(() => ({
  releaseExpiredHolds: vi.fn(async () => ({ released: 2, confirmed: 1 })),
}));
vi.mock("../src/lib/billing/checkout", () => ({ releaseExpiredHolds }));
vi.mock("../src/lib/session-orders/pay", () => ({ SESSION_ORDER_KIND: "session_order", remindUnbooked: vi.fn(async () => 1) }));
vi.mock("../src/lib/session-orders/sign", () => ({ finishUnsent: vi.fn(async () => 1) }));
vi.mock("../src/lib/orders/life", () => ({ lifeDeps: vi.fn(), settleCancels: vi.fn(async () => 3) }));
vi.mock("../src/lib/supabase/admin", () => ({ createAdminClient: () => ({ fake: "admin" }) }));

import { GET as releaseHolds } from "../src/app/api/jobs/release-holds/route";
import { POST as webhook } from "../src/app/api/webhooks/stripe/route";
import { calcomClient, confirmWithRetry, CALCOM_BOOKINGS_API_VERSION } from "../src/lib/billing/calcom-api";

const SECRET = "a-long-random-cron-secret-123";
const call = (headers: Record<string, string> = {}) => new Request("https://app.example.test/api/jobs/release-holds", { headers });

describe("GET /api/jobs/release-holds", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_x");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_x");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_x");
    releaseExpiredHolds.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("401 without the cron secret; the job never runs", async () => {
    expect((await releaseHolds(call())).status).toBe(401);
    expect((await releaseHolds(call({ authorization: "Bearer wrong" }))).status).toBe(401);
    expect(releaseExpiredHolds).not.toHaveBeenCalled();
  });

  it("503 while Stripe is not set up", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    expect((await releaseHolds(call({ authorization: `Bearer ${SECRET}` }))).status).toBe(503);
    expect(releaseExpiredHolds).not.toHaveBeenCalled();
  });

  it("runs with the right secret and reports the counts", async () => {
    const res = await releaseHolds(call({ authorization: `Bearer ${SECRET}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, released: 2, confirmed: 1, reminded: 1, signed: 1, settled: 3 });
  });
});

describe("POST /api/webhooks/stripe", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("503 while Stripe is not set up", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    const res = await webhook(new Request("https://app.example.test/api/webhooks/stripe", { method: "POST", body: "{}" }));
    expect(res.status).toBe(503);
  });
});

describe("Cal.com client", () => {
  it("confirms and declines with the API key and version header", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const c = calcomClient(fetchFn, "cal_key");
    expect(await c.confirm("abc-123")).toEqual({ ok: true });
    expect(await c.decline("abc-123", "not paid")).toEqual({ ok: true });
    expect(seen.map((s) => s.url)).toEqual([
      "https://api.cal.com/v2/bookings/abc-123/confirm", "https://api.cal.com/v2/bookings/abc-123/decline",
    ]);
    const headers = seen[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer cal_key");
    expect(headers["cal-api-version"]).toBe(CALCOM_BOOKINGS_API_VERSION);
    expect(JSON.parse(String(seen[1].init.body))).toEqual({ reason: "not paid" });
  });

  it("refuses an odd booking uid and says when no key is set, without calling out", async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    expect(await calcomClient(fetchFn, "k").confirm("../admin")).toEqual({ ok: false, code: "bad_uid" });
    expect(await calcomClient(fetchFn, "").confirm("abc")).toEqual({ ok: false, code: "not_configured" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("retries a confirmation that failed, and stops on success", async () => {
    let n = 0;
    const client = { confirm: vi.fn(async () => (++n < 2 ? { ok: false as const, code: "http_502" } : { ok: true as const })), decline: vi.fn() };
    expect(await confirmWithRetry(client, "abc", 3, 1)).toEqual({ ok: true });
    expect(client.confirm).toHaveBeenCalledTimes(2);
  });
});
