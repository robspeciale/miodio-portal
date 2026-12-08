// Unit tests for run logging: the automation key check, the strict input
// checks, and POST /api/runs's steps with a fake database. No Supabase needed.
import { describe, expect, it } from "vitest";
import { handleRunReport, type RunStore } from "../src/lib/runs/ingest";
import { hashRunSecret, newRunToken, parseRunToken, secretMatches, tokenFromHeader } from "../src/lib/runs/token";
import { parseRunReport } from "../src/lib/runs/validate";

const AUTOMATION = "f0000000-0000-4000-8000-000000000001";

describe("automation keys", () => {
  it("a new key splits back into its id and secret, and only the hash is kept", () => {
    const { keyId, token, tokenHash } = newRunToken();
    expect(token).toMatch(/^mdr_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
    const parsed = parseRunToken(token)!;
    expect(parsed.keyId).toBe(keyId);
    expect(tokenHash).toBe(hashRunSecret(parsed.secret));
    expect(tokenHash).not.toContain(parsed.secret);
  });

  it("matches only the right secret", () => {
    const { token, tokenHash } = newRunToken();
    const { secret } = parseRunToken(token)!;
    expect(secretMatches(secret, tokenHash)).toBe(true);
    expect(secretMatches(secret.slice(0, -1) + (secret.endsWith("A") ? "B" : "A"), tokenHash)).toBe(false);
    expect(secretMatches(secret, null)).toBe(false);           // unknown key id
    expect(secretMatches(secret, "not a hash")).toBe(false);
    // Even the all-zero placeholder used for unknown keys never matches.
    expect(secretMatches(secret, "0".repeat(64))).toBe(false);
  });

  it("reads only a well-formed Bearer header", () => {
    const { token } = newRunToken();
    expect(tokenFromHeader(`Bearer ${token}`)).not.toBeNull();
    expect(tokenFromHeader(token)).toBeNull();
    expect(tokenFromHeader(`Basic ${token}`)).toBeNull();
    expect(tokenFromHeader(`Bearer ${token}x`)).toBeNull();
    expect(tokenFromHeader(null)).toBeNull();
  });
});

describe("report checks", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  const ok = { run_id: "run-1", result: "success", tasks_done: 3 };

  it("accepts a minimal report, with the time of receipt as finished_at", () => {
    expect(parseRunReport(ok, now)).toEqual({
      ok: true,
      report: { runId: "run-1", result: "success", tasksDone: 3, startedAt: null, finishedAt: now.toISOString() },
    });
  });

  it("accepts start and finish times with a time zone", () => {
    const r = parseRunReport({ ...ok, started_at: "2026-12-08T09:00:00Z", finished_at: "2026-12-08T10:00:00+01:00" }, now);
    expect(r).toMatchObject({ ok: true, report: { startedAt: "2026-12-08T09:00:00.000Z", finishedAt: "2026-12-08T09:00:00.000Z" } });
  });

  it("refuses unknown fields, so no secret or log dump can be stored", () => {
    expect(parseRunReport({ ...ok, api_key: "sk_live_123" }, now)).toEqual({ ok: false, field: "unknown_field" });
    expect(parseRunReport({ ...ok, notes: "x" }, now)).toEqual({ ok: false, field: "unknown_field" });
  });

  it("refuses wrong types and values", () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ ...ok, run_id: "" }, "run_id"],
      [{ ...ok, run_id: "has spaces" }, "run_id"],
      [{ ...ok, run_id: "x".repeat(101) }, "run_id"],
      [{ ...ok, result: "ok" }, "result"],
      [{ ...ok, tasks_done: -1 }, "tasks_done"],
      [{ ...ok, tasks_done: 1.5 }, "tasks_done"],
      [{ ...ok, tasks_done: "3" }, "tasks_done"],
      [{ ...ok, tasks_done: 1_000_001 }, "tasks_done"],
      [{ ...ok, finished_at: "yesterday" }, "finished_at"],
      [{ ...ok, finished_at: "2026-12-08T12:00:00" }, "finished_at"],   // no time zone
      [{ ...ok, finished_at: "2026-12-09T12:00:00Z" }, "finished_at"],  // tomorrow
      [{ ...ok, finished_at: "2026-01-01T12:00:00Z" }, "finished_at"],  // too old
      [{ ...ok, started_at: "2026-12-08T11:00:00Z", finished_at: "2026-12-08T10:00:00Z" }, "started_at"],
    ];
    for (const [body, field] of bad) expect(parseRunReport(body, now)).toEqual({ ok: false, field });
    expect(parseRunReport([ok], now)).toEqual({ ok: false, field: "body" });
    expect(parseRunReport(null, now)).toEqual({ ok: false, field: "body" });
  });
});

describe("POST /api/runs", () => {
  const issued = newRunToken();

  // A fake database holding one automation with the issued key.
  function fakeStore(status = "active") {
    const runs = new Map<string, string>();
    let lookups = 0;
    const store: RunStore = {
      async lookupKey(keyId) {
        lookups++;
        return keyId === issued.keyId ? { automationId: AUTOMATION, tokenHash: issued.tokenHash, status } : null;
      },
      async recordRun(automationId, report) {
        const existing = runs.get(report.runId);
        if (existing) return { runId: existing, duplicate: true };
        runs.set(report.runId, `run-${runs.size + 1}`);
        return { runId: runs.get(report.runId)!, duplicate: false };
      },
    };
    return { store, runs, lookups: () => lookups };
  }

  const post = (body: string, headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/runs", {
      method: "POST",
      headers: { authorization: `Bearer ${issued.token}`, "content-type": "application/json", ...headers },
      body,
    });
  const report = JSON.stringify({ run_id: "r1", result: "success", tasks_done: 5 });

  it("stores a run, and a repeat of it only once", async () => {
    const db = fakeStore();
    const first = await handleRunReport(post(report), db.store);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ run_id: "run-1", duplicate: false });
    const again = await handleRunReport(post(report), db.store);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ run_id: "run-1", duplicate: true });
    expect(db.runs.size).toBe(1);
    expect(first.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a missing, malformed, unknown or wrong key with the same answer", async () => {
    const other = newRunToken();
    const wrongSecret = `mdr_${issued.keyId.replaceAll("-", "")}_${parseRunToken(other.token)!.secret}`;
    for (const authorization of ["", "Bearer nope", `Bearer ${other.token}`, `Bearer ${wrongSecret}`]) {
      const res = await handleRunReport(post(report, { authorization }), fakeStore().store);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("checks the key before reading the body", async () => {
    const db = fakeStore();
    const res = await handleRunReport(post("{not json", { authorization: "Bearer nope" }), db.store);
    expect(res.status).toBe(401);
    expect(db.lookups()).toBe(0);
  });

  it("refuses a retired automation", async () => {
    expect((await handleRunReport(post(report), fakeStore("retired").store)).status).toBe(403);
  });

  it("needs JSON, at most 2 KB, with valid fields, and never echoes the input", async () => {
    const db = fakeStore();
    expect((await handleRunReport(post(report, { "content-type": "text/plain" }), db.store)).status).toBe(415);
    expect((await handleRunReport(post("x".repeat(3000)), db.store)).status).toBe(413);
    expect((await handleRunReport(post("{oops"), db.store)).status).toBe(400);
    const secret = JSON.stringify({ run_id: "r2", result: "success", tasks_done: 1, password: "hunter2" });
    const res = await handleRunReport(post(secret), db.store);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain("hunter2");
    expect(JSON.parse(text)).toEqual({ error: "invalid_field", field: "unknown_field" });
    expect(db.runs.size).toBe(0);
  });

  it("a body bigger than declared is still cut off", async () => {
    // No content-length: the size is counted while reading.
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode("x".repeat(500)));
        c.close();
      },
    });
    const req = new Request("http://localhost/api/runs", {
      method: "POST",
      headers: { authorization: `Bearer ${issued.token}`, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect((await handleRunReport(req, fakeStore().store)).status).toBe(413);
  });

  it("a database failure answers 500 without details", async () => {
    const broken: RunStore = {
      lookupKey: async () => ({ automationId: AUTOMATION, tokenHash: issued.tokenHash, status: "active" }),
      recordRun: async () => {
        throw new Error("connection details here");
      },
    };
    const res = await handleRunReport(post(report), broken);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_error" });
  });
});
