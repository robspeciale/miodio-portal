// Unit tests for the daily AI projection job's door: GET /api/jobs/ai-projection
// runs only for Vercel Cron, which sends "Authorization: Bearer <CRON_SECRET>".
// The projection itself is faked here (it is tested in tests/ai-run.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { checkProjection } = vi.hoisted(() => ({
  checkProjection: vi.fn(async () => ({ projectedMicro: 162_000_000, alerted: true })),
}));
vi.mock("../src/lib/ai/run", () => ({ checkProjection }));
vi.mock("../src/lib/ai/store", () => ({ realAiDeps: () => ({ fake: "deps" }) }));

import { GET } from "../src/app/api/jobs/ai-projection/route";

const SECRET = "a-long-random-cron-secret-123";
const call = (headers: Record<string, string> = {}) => new Request("https://app.example.test/api/jobs/ai-projection", { headers });

describe("GET /api/jobs/ai-projection", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    checkProjection.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("401 without the right secret; the projection never runs", async () => {
    expect((await GET(call())).status).toBe(401);
    expect((await GET(call({ authorization: "Bearer nope" }))).status).toBe(401);
    expect(checkProjection).not.toHaveBeenCalled();
  });

  it("runs with the right secret and answers the projection, never cached", async () => {
    const res = await GET(call({ authorization: `Bearer ${SECRET}` }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, projectedMicroUsd: 162_000_000, alerted: true });
    expect(checkProjection).toHaveBeenCalledWith({ fake: "deps" });
  });

  it("a failure answers 500 with no details", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    checkProjection.mockRejectedValueOnce(new Error("db down"));
    const res = await GET(call({ authorization: `Bearer ${SECRET}` }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "server_error" });
  });
});
