// Checks that the security policy blocks what it should.
import { describe, expect, it } from "vitest";
import { buildCsp } from "../src/lib/csp";

describe("buildCsp", () => {
  const csp = buildCsp("abc123", false, "https://example.supabase.co");

  it("only runs scripts that carry this request's nonce", () => {
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval"); // eval is allowed only in local development
  });

  it("refuses to be shown inside another site's frame", () => {
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("lets the browser talk only to us and our Supabase project", () => {
    expect(csp).toContain("connect-src 'self' https://example.supabase.co wss://example.supabase.co");
  });

  it("lets the phone app's worker load only from our own site", () => {
    expect(csp).toContain("worker-src 'self'");
    expect(csp).not.toMatch(/worker-src[^;]*(blob:|\*|https:)/);
  });

  it("allows only Stripe's payment fields and Cloudflare's bot check in frames", () => {
    expect(csp).toContain("frame-src https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com");
    expect(csp).toMatch(/connect-src [^;]*https:\/\/api\.stripe\.com/);
    expect(csp).not.toMatch(/frame-src[^;]*\*/);
  });
});
