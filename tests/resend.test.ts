// The Resend email client (src/lib/email/resend.ts), with a pretend fetch:
// nothing leaves this machine.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { FROM_ADDRESS, escapeHtml, sendEmail } = await import("../src/lib/email/resend");

const email = { to: "ann@example.test", subject: "Hello", html: "<p>Hi</p>", text: "Hi" };
const reply = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("sendEmail", () => {
  const saved = process.env.RESEND_API_KEY;
  beforeEach(() => { process.env.RESEND_API_KEY = "re_test_key"; });
  afterEach(() => { process.env.RESEND_API_KEY = saved; });

  it("with no key, sends nothing and says why", async () => {
    delete process.env.RESEND_API_KEY;
    const fetchFn = reply(200, { id: "x" });
    expect(await sendEmail(email, fetchFn)).toEqual({ status: "skipped", reason: "no key" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("posts the email to Resend from our sending domain, with the key and the retry key", async () => {
    const fetchFn = reply(200, { id: "49a3999c" });
    expect(await sendEmail({ ...email, idempotencyKey: "notification/1" }, fetchFn)).toEqual({ status: "sent", id: "49a3999c" });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_key");
    expect(headers["Idempotency-Key"]).toBe("notification/1");
    expect(JSON.parse(String(init?.body))).toEqual({ from: FROM_ADDRESS, to: ["ann@example.test"], subject: "Hello", html: "<p>Hi</p>", text: "Hi" });
    expect(FROM_ADDRESS).toMatch(/@e\.miodiollc\.com>$/);
  });

  it("a refusal is reported with Resend's reason, never the key", async () => {
    const result = await sendEmail(email, reply(422, { name: "validation_error", message: "Invalid `to` field" }));
    expect(result).toEqual({ status: "failed", reason: "422 validation_error Invalid `to` field" });
    expect(JSON.stringify(result)).not.toContain("re_test_key");
  });

  it("a network failure is reported, not thrown", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => { throw new Error("connection reset"); });
    expect(await sendEmail(email, fetchFn)).toEqual({ status: "failed", reason: "network: connection reset" });
  });
});

describe("escapeHtml", () => {
  it("makes a client's words safe inside an email", () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;");
  });
});
