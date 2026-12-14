// The steps after signing (src/lib/agreements/after-sign.ts), with pretend
// storage, email, billing and database: nothing leaves this machine.
// Also: the email helper sends the PDF as an attachment, the signed-PDF
// email names the agreement, and /agreements is a client page.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { afterContractSigned, signedFileName } = await import("../src/lib/agreements/after-sign");
const { sendEmail } = await import("../src/lib/email/resend");
const { signedAgreementEmail } = await import("../src/lib/agreements/email");
const { routeFor } = await import("../src/lib/auth/route-for");
type Deps = import("../src/lib/agreements/after-sign").AfterSignDeps;
type Bundle = import("../src/lib/agreements/after-sign").SignedBundle;

const bundle: Bundle = {
  contractId: "c0ffee00-0000-4000-8000-000000000001",
  orgId: "a0000000-0000-4000-8000-00000000000a",
  quoteId: "q0000000-0000-4000-8000-000000000001",
  title: "MioDio Command Center Agreement",
  body: "The agreement text.",
  sha256: "a".repeat(64),
  clientCompany: "Acme Co",
  hasPdf: false,
  kind: "portal",
  depositPercent: 50,
  lines: [{ offerId: "o1", description: "MioDio Command Center Full", amountCents: 500000 }],
  signature: {
    typedName: "Ann Owner", method: "typed", drawnPng: null, signedAt: "2026-12-12T15:00:00Z",
    email: "ann@example.test", consentVersion: "esign-2026-12-12",
  },
  events: [{ event: "signed", at: "2026-12-12T15:00:00Z", who: "ann@example.test", ip: "192.0.2.44", ipSource: "portal_signed", userAgent: "Test" }],
};

// Pretend outside world; each piece can be replaced per test.
function fakes(over: Partial<Deps> = {}, b: Bundle = bundle) {
  const deps: Deps = {
    load: vi.fn(async () => b),
    savePdf: vi.fn(async () => undefined),
    sendEmail: vi.fn(async () => ({ status: "sent" as const, id: "e1" })),
    createDepositInvoice: vi.fn(async () => ({ invoiceId: "in_1" })),
    noteOnDeal: vi.fn(async () => undefined),
    log: vi.fn(async () => undefined),
    ...over,
  };
  return deps;
}

describe("after signing", () => {
  it("makes and stores the PDF, emails both sides, and asks billing for the deposit", async () => {
    const deps = fakes();
    expect(await afterContractSigned(bundle.contractId, deps)).toEqual({ pdf: "made", emails: 2, deposit: "created" });
    const [, bytes, name] = vi.mocked(deps.savePdf).mock.calls[0];
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(name).toBe("MioDio Command Center Agreement - signed.pdf");
    const to = vi.mocked(deps.sendEmail).mock.calls.map(([e]) => e.to).sort();
    expect(to).toEqual(["ann@example.test", "sales@miodiollc.com"]);
    expect(vi.mocked(deps.sendEmail).mock.calls[0][0].attachments?.[0].filename).toBe(name);
    expect(deps.createDepositInvoice).toHaveBeenCalledWith({
      orgId: bundle.orgId, quoteId: bundle.quoteId, lines: bundle.lines, depositPercent: 50,
    });
    expect(deps.noteOnDeal).not.toHaveBeenCalled();
  });

  it("with no deposit invoice (the stub, or billing said no), the agreement stays on the deal", async () => {
    const deps = fakes({ createDepositInvoice: vi.fn(async () => null) });
    expect((await afterContractSigned(bundle.contractId, deps))?.deposit).toBe("pending");
    expect(deps.noteOnDeal).toHaveBeenCalledWith(bundle.orgId, expect.stringMatching(/no deposit invoice/));
    const failing = fakes({ createDepositInvoice: vi.fn(async () => { throw new Error("stripe down"); }) });
    expect((await afterContractSigned(bundle.contractId, failing))?.deposit).toBe("failed");
    expect(failing.noteOnDeal).toHaveBeenCalled();
    // The log gets a short code, never the error's words.
    expect(JSON.stringify(vi.mocked(failing.log).mock.calls)).not.toMatch(/stripe down/);
  });

  it("a storage failure is logged and the deposit step still runs", async () => {
    const deps = fakes({ savePdf: vi.fn(async () => { throw new Error("upload"); }) });
    expect(await afterContractSigned(bundle.contractId, deps)).toEqual({ pdf: "failed", emails: 0, deposit: "created" });
    expect(vi.mocked(deps.log).mock.calls.map((c) => c[0])).toContain("contracts.pdf_failed");
  });

  it("running again does not make or email the PDF twice", async () => {
    const deps = fakes({}, { ...bundle, hasPdf: true });
    expect(await afterContractSigned(bundle.contractId, deps)).toEqual({ pdf: "exists", emails: 0, deposit: "created" });
    expect(deps.savePdf).not.toHaveBeenCalled();
    expect(deps.sendEmail).not.toHaveBeenCalled();
  });

  it("an agreement that is not signed does nothing", async () => {
    const deps = fakes({ load: vi.fn(async () => null) });
    expect(await afterContractSigned("x", deps)).toBeNull();
    expect(deps.createDepositInvoice).not.toHaveBeenCalled();
  });
});

describe("the signed-agreement email", () => {
  it("escapes the company name and carries the PDF", () => {
    const email = signedAgreementEmail({
      to: "ann@example.test", title: "Agreement", clientCompany: "<b>Acme</b>", contractId: bundle.contractId,
      pdfBase64: "JVBERi0=", fileName: "Signed.pdf",
    });
    expect(email.html).toContain("&lt;b&gt;Acme&lt;/b&gt;");
    expect(email.html).not.toContain("<b>Acme</b>");
    expect(email.attachments).toEqual([{ filename: "Signed.pdf", content: "JVBERi0=" }]);
    expect(email.idempotencyKey).toContain(bundle.contractId);
  });

  it("the email helper passes attachments to Resend", async () => {
    const saved = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = "re_test_key";
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ id: "x" }), { status: 200 }));
    await sendEmail({ to: "a@example.test", subject: "s", html: "h", text: "t", attachments: [{ filename: "a.pdf", content: "QQ==" }] }, fetchFn);
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body)).attachments).toEqual([{ filename: "a.pdf", content: "QQ==" }]);
    process.env.RESEND_API_KEY = saved;
  });
});

describe("routes", () => {
  it("/agreements is a client page: clients open it, the team is sent to its dashboard", () => {
    const client = { signedIn: true, staffRole: null, aal: "aal1" as const, hasTwoFactor: false };
    const staff = { signedIn: true, staffRole: "admin" as const, aal: "aal2" as const, hasTwoFactor: true };
    expect(routeFor("/agreements/contract/x", client)).toBeNull();
    expect(routeFor("/agreements", { ...client, signedIn: false })).toBe("/sign-in");
    expect(routeFor("/agreements", staff)).toBe("/team");
    expect(routeFor("/team/quotes", staff)).toBeNull();
  });
});

describe("signed file name", () => {
  it("names the file after the agreement", () => {
    expect(signedFileName("Proposal MD-1001, NDA and Terms of Service", "7b97ccdf-0000")).toBe("Proposal MD-1001, NDA and Terms of Service - signed.pdf");
    expect(signedFileName('A/B: "x"?', "7b97ccdf-0000")).toBe("A B x - signed.pdf");
    expect(signedFileName("///", "7b97ccdf-0000")).toBe("Signed agreement 7b97ccdf.pdf");
  });
});
