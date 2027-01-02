// Unit tests for the public capture routes' building blocks: strict input
// checks, CORS, the Turnstile check (Cloudflare is replaced by a fake
// fetch), the rate limit (the database is replaced by a fake), and the
// Cal.com signature and payload reader. No network, no database.
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { allowedOrigins, checkOrigin, corsHeaders } from "../src/lib/capture/cors";
import { SITEVERIFY_URL, TEST_SECRET_ALWAYS_PASSES, turnstileSecret, verifyTurnstile } from "../src/lib/capture/turnstile";
import { fingerprint, LIMITS, underLimit } from "../src/lib/capture/rate-limit";
import { parseCalculator, parsePlan, parseSubscribe, readEmail } from "../src/lib/capture/validate";
import { eventTypeMap, parseCalWebhook, verifyCalSignature } from "../src/lib/capture/calcom";

const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const UUID = "40000000-0000-4000-8000-000000000001";

describe("input checks", () => {
  it("accepts and tidies a normal email; refuses the rest", () => {
    expect(readEmail("  Ana.Smith+news@Example.COM ")).toBe("ana.smith+news@example.com");
    for (const bad of ["", "ana", "ana@", "@example.com", "ana@example", "ana smith@example.com", "a@b..com", 42, null,
      `${"a".repeat(250)}@example.com`, "ana@exa_mple.com", "ana\n@example.com"]) {
      expect(readEmail(bad)).toBeNull();
    }
  });

  it("subscribe: needs a ticked consent box, a wording version and a token; no extra fields", () => {
    const ok = { email: "ana@example.com", consent: true, consentVersion: "2026-12-v1", turnstileToken: TOKEN };
    expect(parseSubscribe(ok)).toEqual({ ...{ email: "ana@example.com", consentVersion: "2026-12-v1", turnstileToken: TOKEN }, source: "site_footer" });
    expect(parseSubscribe({ ...ok, source: "exit_offer" })?.source).toBe("exit_offer");
    expect(parseSubscribe({ ...ok, consent: false })).toBeNull();
    expect(parseSubscribe({ ...ok, consent: "yes" })).toBeNull();
    expect(parseSubscribe({ ...ok, consentVersion: undefined })).toBeNull();
    expect(parseSubscribe({ ...ok, consentVersion: "v 1" })).toBeNull();
    expect(parseSubscribe({ ...ok, source: "portal" })).toBeNull(); // only the portal itself uses that
    expect(parseSubscribe({ ...ok, turnstileToken: "" })).toBeNull();
    expect(parseSubscribe({ ...ok, turnstileToken: "x".repeat(2049) })).toBeNull();
    expect(parseSubscribe({ ...ok, status: "subscribed" })).toBeNull(); // unknown field
    expect(parseSubscribe([ok])).toBeNull();
    expect(parseSubscribe(null)).toBeNull();
  });

  it("calculator: whole cents, a small flat list of inputs, newsletter only with its wording", () => {
    const ok = { email: "ana@example.com", inputs: { hoursPerWeek: 6, people: 3, task: "invoices", remote: true }, annualCostCents: 2340000, turnstileToken: TOKEN };
    expect(parseCalculator(ok)).toMatchObject({ hourlyRateCents: 7500, annualCostCents: 2340000, newsletter: null });
    expect(parseCalculator({ ...ok, newsletter: true, consentVersion: "v1" })?.newsletter).toEqual({ consentVersion: "v1" });
    expect(parseCalculator({ ...ok, newsletter: true })).toBeNull();
    expect(parseCalculator({ ...ok, newsletter: "true", consentVersion: "v1" })).toBeNull();
    expect(parseCalculator({ ...ok, annualCostCents: 12.5 })).toBeNull();
    expect(parseCalculator({ ...ok, annualCostCents: -1 })).toBeNull();
    expect(parseCalculator({ ...ok, annualCostCents: "100" })).toBeNull();
    expect(parseCalculator({ ...ok, hourlyRateCents: 1e9 })).toBeNull();
    expect(parseCalculator({ ...ok, inputs: [] })).toBeNull();
    expect(parseCalculator({ ...ok, inputs: { nested: { a: 1 } } })).toBeNull();
    expect(parseCalculator({ ...ok, inputs: { "bad key": 1 } })).toBeNull();
    expect(parseCalculator({ ...ok, inputs: { note: "x".repeat(201) } })).toBeNull();
    expect(parseCalculator({ ...ok, inputs: { n: Number.POSITIVE_INFINITY } })).toBeNull();
    expect(parseCalculator({ ...ok, inputs: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`k${i}`, i])) })).toBeNull();
    expect(parseCalculator({ ...ok, userId: UUID })).toBeNull();
  });

  it("plan: needs the chat or the plan id, as a real UUID", () => {
    const ok = { email: "ana@example.com", intakeSessionId: UUID, turnstileToken: TOKEN };
    expect(parsePlan(ok)).toEqual({ email: "ana@example.com", intakeSessionId: UUID, livePlanId: null, newsletter: null, turnstileToken: TOKEN });
    expect(parsePlan({ email: "ana@example.com", livePlanId: UUID.toUpperCase(), turnstileToken: TOKEN })?.livePlanId).toBe(UUID);
    expect(parsePlan({ email: "ana@example.com", turnstileToken: TOKEN })).toBeNull();
    expect(parsePlan({ ...ok, intakeSessionId: "1; drop table" })).toBeNull();
    expect(parsePlan({ ...ok, livePlanId: "nope" })).toBeNull();
    expect(parsePlan({ ...ok, newsletter: true, consentVersion: "v1" })?.newsletter).toEqual({ consentVersion: "v1" });
    expect(parsePlan({ ...ok, orgId: UUID })).toBeNull();
  });
});

describe("CORS", () => {
  it("in production allows only miodiollc.com and www.miodiollc.com", () => {
    expect(allowedOrigins("production")).toEqual(["https://miodiollc.com", "https://www.miodiollc.com"]);
    expect(checkOrigin("https://www.miodiollc.com", "production")).toBe("allowed");
    expect(checkOrigin("http://localhost:3000", "production")).toBe("forbidden");
    expect(checkOrigin("https://miodiollc.com.evil.example", "production")).toBe("forbidden");
    expect(checkOrigin("http://miodiollc.com", "production")).toBe("forbidden");
    expect(checkOrigin(null, "production")).toBe("none");
  });
  it("adds localhost:3000 and :3001 outside production", () => {
    expect(checkOrigin("http://localhost:3001", "development")).toBe("allowed");
    expect(checkOrigin("http://localhost:3002", "development")).toBe("forbidden");
  });
  it("lets a preview of the website in on the test site only", () => {
    const preview = "https://preview.example";
    vi.stubEnv("TEST_SITE_ORIGINS", `${preview}, http://not-secure.example`);
    // The live portal has no test tools: the setting alone opens nothing.
    vi.stubEnv("PORTAL_TEST_TOOLS", "");
    expect(checkOrigin(preview, "production")).toBe("forbidden");
    vi.stubEnv("PORTAL_TEST_TOOLS", "1");
    expect(checkOrigin(preview, "production")).toBe("allowed");
    expect(checkOrigin(`${preview}.evil.example`, "production")).toBe("forbidden");
    expect(checkOrigin("http://not-secure.example", "production")).toBe("forbidden");
    vi.unstubAllEnvs();
  });
  it("answers an allowed site with its own origin, and others with nothing", () => {
    expect(corsHeaders("https://miodiollc.com", "production")).toMatchObject({
      "Access-Control-Allow-Origin": "https://miodiollc.com",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      Vary: "Origin",
    });
    expect(corsHeaders("https://evil.example", "production")).toEqual({ Vary: "Origin" });
    expect(corsHeaders("https://miodiollc.com", "production")).not.toHaveProperty("Access-Control-Allow-Credentials");
  });
});

describe("Turnstile", () => {
  it("uses the real key when set; the test key only outside production; nothing in production without a key", () => {
    expect(turnstileSecret({ TURNSTILE_SECRET_KEY: "real", NODE_ENV: "production" })).toBe("real");
    expect(turnstileSecret({ NODE_ENV: "development" })).toBe(TEST_SECRET_ALWAYS_PASSES);
    expect(turnstileSecret({ NODE_ENV: "test" })).toBe(TEST_SECRET_ALWAYS_PASSES);
    expect(turnstileSecret({ NODE_ENV: "production" })).toBeNull();
    expect(turnstileSecret({ TURNSTILE_SECRET_KEY: "", NODE_ENV: "production" })).toBeNull();
  });

  const cloudflare = (answer: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(answer), { status })) as unknown as typeof fetch;

  it("asks Cloudflare's siteverify with the secret, token and visitor IP", async () => {
    const fake = cloudflare({ success: true });
    expect(await verifyTurnstile(TOKEN, "203.0.113.7", "secret-1", fake)).toBe(true);
    const [url, init] = (fake as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(SITEVERIFY_URL);
    expect(init.method).toBe("POST");
    const sent = init.body as URLSearchParams;
    expect(sent.get("secret")).toBe("secret-1");
    expect(sent.get("response")).toBe(TOKEN);
    expect(sent.get("remoteip")).toBe("203.0.113.7");
    expect(sent.get("idempotency_key")).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("says no when Cloudflare says no, errors, is unreachable, or answers oddly", async () => {
    expect(await verifyTurnstile(TOKEN, null, "s", cloudflare({ success: false, "error-codes": ["timeout-or-duplicate"] }))).toBe(false);
    expect(await verifyTurnstile(TOKEN, null, "s", cloudflare({ success: true }, 500))).toBe(false);
    expect(await verifyTurnstile(TOKEN, null, "s", cloudflare({ success: "true" }))).toBe(false);
    expect(await verifyTurnstile(TOKEN, null, "s", (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe(false);
  });
  it("refuses without asking when there is no secret (production without a key) or no token", async () => {
    const fake = cloudflare({ success: true });
    expect(await verifyTurnstile(TOKEN, null, null, fake)).toBe(false);
    expect(await verifyTurnstile("", null, "s", fake)).toBe(false);
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("rate limit", () => {
  it("sends a fingerprint, never the IP, with the route's limit", async () => {
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    expect(await underLimit({ rpc } as never, "subscribe", "203.0.113.7")).toBe(true);
    expect(rpc).toHaveBeenCalledWith("capture_rate_limit", {
      p_bucket: "subscribe",
      p_key_hash: fingerprint("203.0.113.7"),
      p_limit: LIMITS.subscribe.limit,
      p_window_seconds: LIMITS.subscribe.windowSeconds,
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("203.0.113.7");
    expect(fingerprint("203.0.113.7")).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint(null)).toBe(fingerprint("unknown"));
  });
  it("refuses when the database says the limit is reached", async () => {
    const rpc = vi.fn(async () => ({ data: false, error: null }));
    expect(await underLimit({ rpc } as never, "plan", "203.0.113.7")).toBe(false);
  });
  it("does not let a request through when the count fails", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { code: "57014" } }));
    await expect(underLimit({ rpc } as never, "plan", "203.0.113.7")).rejects.toThrow();
  });
});

describe("Cal.com webhook", () => {
  const secret = "whsec-test";
  const sign = (body: string, key = secret) => createHmac("sha256", key).update(body).digest("hex");
  const body = JSON.stringify({ triggerEvent: "BOOKING_CREATED", payload: { uid: "abc" } });

  it("accepts only the exact HMAC-SHA256 of the raw body with our secret", () => {
    expect(verifyCalSignature(body, sign(body), secret)).toBe(true);
    expect(verifyCalSignature(body, sign(body).toUpperCase(), secret)).toBe(true);
    expect(verifyCalSignature(`${body} `, sign(body), secret)).toBe(false); // body changed
    expect(verifyCalSignature(body, sign(body, "other"), secret)).toBe(false); // other secret
    expect(verifyCalSignature(body, `sha256=${sign(body)}`, secret)).toBe(false);
    expect(verifyCalSignature(body, "no-secret-provided", secret)).toBe(false);
    expect(verifyCalSignature(body, null, secret)).toBe(false);
    expect(verifyCalSignature(body, sign(body, ""), undefined)).toBe(false); // we have no secret: refuse all
  });

  const types = eventTypeMap("9001=clarity_remote, 9002=kickoff, 9003=bogus, x=kickoff");
  const event = (triggerEvent: string, payload: Record<string, unknown>) => ({ triggerEvent, createdAt: "2026-12-08T00:00:00Z", payload });
  const created = {
    uid: "cal-uid-1", eventTypeId: 9001, type: "clarity-session",
    startTime: "2026-12-15T15:00:00.000Z", endTime: "2026-12-15T16:00:00.000Z",
    attendees: [{ name: "Ana Smith", email: "Ana@Example.com", timeZone: "America/New_York" }],
    organizer: { name: "Host", email: "host@miodiollc.com" }, status: "PENDING",
  };

  it("reads the event-type list, skipping anything malformed", () => {
    expect([...types.entries()]).toEqual([["9001", "clarity_remote"], ["9002", "kickoff"]]);
  });
  it("reads a new booking", () => {
    expect(parseCalWebhook(event("BOOKING_REQUESTED", created), types)).toEqual({
      kind: "booking",
      booking: {
        trigger: "BOOKING_REQUESTED", uid: "cal-uid-1", previousUid: null, eventTypeId: "9001", bookingType: "clarity_remote",
        starts: "2026-12-15T15:00:00.000Z", ends: "2026-12-15T16:00:00.000Z",
        attendeeName: "Ana Smith", attendeeEmail: "ana@example.com", hostEmail: "host@miodiollc.com", hostName: "Host", chatId: null,
      },
    });
  });
  it("a Clarity Call booked in the website chat names its chat", () => {
    const chat = "50000000-0000-4000-8000-000000000001";
    const read = (metadata: unknown) => parseCalWebhook(event("BOOKING_CREATED", { ...created, eventTypeId: 9004, metadata }), eventTypeMap("9004=plan_review"));
    expect(read({ intakeSessionId: chat })).toMatchObject({ booking: { bookingType: "plan_review", chatId: chat } });
    for (const other of [undefined, {}, { intakeSessionId: "x" }]) expect(read(other)).toMatchObject({ booking: { chatId: null } });
  });
  it("reads a reschedule's previous uid and a cancellation's uid", () => {
    const moved = parseCalWebhook(event("BOOKING_RESCHEDULED", { ...created, uid: "cal-uid-2", rescheduleUid: "cal-uid-1" }), types);
    expect(moved).toMatchObject({ kind: "booking", booking: { uid: "cal-uid-2", previousUid: "cal-uid-1" } });
    expect(parseCalWebhook(event("BOOKING_CANCELLED", { uid: "cal-uid-2" }), types)).toMatchObject({
      kind: "booking", booking: { trigger: "BOOKING_CANCELLED", uid: "cal-uid-2", bookingType: null },
    });
  });
  it("ignores other events and event types we do not track", () => {
    expect(parseCalWebhook(event("MEETING_ENDED", created), types)).toEqual({ kind: "ignore" });
    expect(parseCalWebhook(event("BOOKING_CREATED", { ...created, eventTypeId: 777 }), types)).toEqual({ kind: "ignore" });
  });
  it("refuses malformed bookings", () => {
    for (const bad of [
      { ...created, uid: "has spaces" },
      { ...created, startTime: "tomorrow" },
      { ...created, endTime: created.startTime },
      { ...created, attendees: [] },
      { ...created, attendees: [{ name: "x", email: "not-an-email" }] },
      { ...created, rescheduleUid: "../x" },
    ]) {
      expect(parseCalWebhook(event("BOOKING_CREATED", bad), types)).toEqual({ kind: "invalid" });
    }
    expect(parseCalWebhook({ payload: created }, types)).toEqual({ kind: "invalid" });
    expect(parseCalWebhook("text", types)).toEqual({ kind: "invalid" });
  });
});
