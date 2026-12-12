// Unit tests for the scheduled jobs' doors: GET /api/jobs/digest and
// GET /api/jobs/vault-purge run only for Vercel Cron, which sends
// "Authorization: Bearer <CRON_SECRET>". The work itself is faked here
// (it is tested in tests/notify.test.ts and tests/vault.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { sendDueDigests, purgeExpiredLogins } = vi.hoisted(() => ({
  sendDueDigests: vi.fn<(...args: unknown[]) => Promise<number>>(async () => 3),
  purgeExpiredLogins: vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; value: number; code: string }>>(
    async () => ({ ok: true, value: 2, code: "failed" })),
}));
vi.mock("../src/lib/notifications/notify", () => ({ sendDueDigests }));
vi.mock("../src/lib/notifications/store", () => ({ supabaseStore: () => ({ fake: "store" }) }));
vi.mock("../src/lib/vault/service", () => ({ purgeExpiredLogins }));
vi.mock("../src/lib/supabase/admin", () => ({ createAdminClient: () => ({ fake: "admin" }) }));

import { GET as digest } from "../src/app/api/jobs/digest/route";
import { GET as purge } from "../src/app/api/jobs/vault-purge/route";
import { HOURLY_SCHEDULE, isCronRequest } from "../src/lib/jobs/cron-auth";

const SECRET = "a-long-random-cron-secret-123";
const call = (headers: Record<string, string> = {}) => new Request("https://app.example.test/api/jobs/x", { headers });
const bearer = (value = SECRET) => ({ authorization: `Bearer ${value}` });

describe("isCronRequest", () => {
  it("accepts only the exact Bearer secret, and nothing when no secret is set", () => {
    expect(isCronRequest(call(bearer()), SECRET)).toBe(true);
    expect(isCronRequest(call(bearer("wrong")), SECRET)).toBe(false);
    expect(isCronRequest(call({ authorization: SECRET }), SECRET)).toBe(false);       // no "Bearer "
    expect(isCronRequest(call(), SECRET)).toBe(false);
    expect(isCronRequest(call(bearer("")), "")).toBe(false);                          // not configured
    expect(isCronRequest(call(bearer("undefined")), undefined)).toBe(false);
  });
});

describe.each([
  ["digest", digest, sendDueDigests],
  ["vault-purge", purge, purgeExpiredLogins],
] as const)("GET /api/jobs/%s", (_name, route, work) => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    work.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("401 without the secret, with a wrong one, or when CRON_SECRET is not set; the work never runs", async () => {
    expect((await route(call())).status).toBe(401);
    expect((await route(call(bearer("nope")))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await route(call(bearer("")))).status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it("runs with the right secret, and the answer is never cached", async () => {
    const res = await route(call(bearer()));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe("the digest job's timing", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    sendDueDigests.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("once a day (Hobby): sends every waiting digest, whatever hour each person chose", async () => {
    const res = await digest(call({ ...bearer(), "x-vercel-cron-schedule": "0 13 * * *" }));
    expect(await res.json()).toEqual({ ok: true, people: 3 });
    expect(sendDueDigests.mock.calls[0][2]).toEqual({ anyHour: true });
  });

  it("every hour (Pro): sends only the digests whose hour it is", async () => {
    await digest(call({ ...bearer(), "x-vercel-cron-schedule": HOURLY_SCHEDULE }));
    expect(sendDueDigests.mock.calls[0][2]).toEqual({ anyHour: false });
  });

  it("a failure answers 500 with no details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    sendDueDigests.mockRejectedValueOnce(Object.assign(new Error("db down at 10.0.0.1"), { code: "57P01" }));
    const res = await digest(call(bearer()));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "server_error" });
    expect(log).toHaveBeenCalledWith("digest job failed", "57P01");
    log.mockRestore();
  });
});

describe("the vault purge job", () => {
  beforeEach(() => vi.stubEnv("CRON_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());

  it("reports how many saved logins were deleted, or 500 on failure", async () => {
    expect(await (await purge(call(bearer()))).json()).toEqual({ ok: true, deleted: 2 });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    purgeExpiredLogins.mockResolvedValueOnce({ ok: false, value: 0, code: "failed" });
    expect((await purge(call(bearer()))).status).toBe(500);
    log.mockRestore();
  });
});
