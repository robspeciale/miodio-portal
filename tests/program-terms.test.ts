// Unit tests for the referral programs' terms and rules outside the
// database (no network):
//   * the terms are word for word the supplied text, and their blanks are
//     filled in; the publishing date can't be forgotten
//   * the cookie that remembers referral links: newest first, the time and
//     kind of each, a typed code is kept, junk is ignored
//   * the 60-day credit notices: a last day is set only after an email left
// The rules in the database: tests/db/program-terms.test.ts and
// tests/db/program-closing.test.ts.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PARTNER_TERMS } from "../src/lib/referrals/terms/partner";
import { CUSTOMER_TERMS } from "../src/lib/referrals/terms/customer";
import { programTerms } from "../src/lib/referrals/terms/text";
import {
  CUSTOMER_DISCLOSURE, CUSTOMER_TERMS_VERSION, PARTNER_DISCLOSURES, PARTNER_TERMS_VERSION, PROGRAM_TERMS_EFFECTIVE,
} from "../src/lib/referrals/terms/versions";
import { addLink, linkCookieOptions, linksFromCookies, readLinks } from "../src/lib/referrals/links";
import { noticeEmail, sendCreditNotices } from "../src/lib/referrals/notices";
import { codeEmail } from "../src/lib/referrals/code-email";
import { CLEAN_UP } from "../src/lib/referrals/terms/versions";
import type { Email } from "../src/lib/email/resend";

const sha = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

describe("the program terms", () => {
  it("are word for word the supplied text", () => {
    // The fingerprints of the two files as they were supplied on 2027-01-02,
    // with the reused-codes answer of the same day put in (Partner Terms 8.5, 8.6,
    // 11.2 and 11.4, Referral Terms 7.3 and 8.5).
    // A new wording is a new version: change both on purpose.
    expect(sha(PARTNER_TERMS)).toBe("c806df8713629a1cc6fdba1d23e4596f5669339f15de178921f9f17ef95f6605");
    expect(sha(CUSTOMER_TERMS)).toBe("db7560bd4ccae4e9a38ae820dad1ab59b631b10bcae62bbe98570298788fb211");
    expect(PARTNER_TERMS).toContain(PARTNER_TERMS_VERSION);
    expect(CUSTOMER_TERMS).toContain(CUSTOMER_TERMS_VERSION);
  });

  it("fill in the 90 days", () => {
    for (const text of [programTerms("partner"), programTerms("client")]) {
      expect(text).not.toContain("[90]");
      expect(text).toContain("90 days");
    }
  });

  it("contain the sample disclosures exactly", () => {
    for (const d of PARTNER_DISCLOSURES) expect(PARTNER_TERMS).toContain(`${d.where} "${d.words}"`);
    expect(CUSTOMER_TERMS).toContain(`"${CUSTOMER_DISCLOSURE}"`);
  });

  // Fails on GitHub on purpose until the day of publishing is filled in, so
  // the terms can't go live with "[date posted]" in them.
  it.runIf(process.env.GITHUB_ACTIONS)("have their effective date", () => {
    expect(PROGRAM_TERMS_EFFECTIVE).toMatch(/^[A-Z][a-z]+ \d{1,2}, \d{4}$/);
  });
});

describe("the cookie that remembers referral links", () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, n));

  it("keeps every link, newest first, with its time", () => {
    const value = addLink(addLink(undefined, "anna", false, day(1)), "ben", false, day(2));
    expect(readLinks(value, day(3))).toEqual([
      { code: "ben", at: day(2).toISOString(), typed: false },
      { code: "anna", at: day(1).toISOString(), typed: false },
    ]);
  });

  it("moves a code that is used again to the front, and keeps ten at most", () => {
    let value: string | undefined;
    for (let i = 1; i <= 12; i++) value = addLink(value, `code${i}`, false, day(i));
    expect(readLinks(value, day(20))).toHaveLength(10);
    value = addLink(value, "CODE5", false, day(13));
    const codes = readLinks(value, day(20)).map((l) => l.code);
    expect(codes[0]).toBe("CODE5");
    expect(codes).not.toContain("code5");
  });

  it("does not lose a typed code when its link is used later", () => {
    const value = addLink(addLink(undefined, "anna", true, day(1)), "anna", false, day(2));
    expect(readLinks(value, day(3)).some((l) => l.typed)).toBe(true);
  });

  it("ignores junk, and times in the future", () => {
    expect(readLinks("<script>~a.b~anna.zzzzzzzz.l~~ben.1.x", day(1))).toEqual([]);
  });

  it("still reads the older cookie, last", () => {
    const jar: Record<string, string> = { miodio_ref: "old-code", miodio_refs: addLink(undefined, "anna", false, day(1)) };
    expect(linksFromCookies((n) => jar[n], day(2)).map((l) => [l.code, l.at])).toEqual([
      ["anna", day(1).toISOString()], ["old-code", null],
    ]);
  });

  it("is shared on miodiollc.com only, for 90 days", () => {
    expect(linkCookieOptions(new URL("https://portal.miodiollc.com/r/a"))).toMatchObject({ domain: ".miodiollc.com", maxAge: 90 * 86_400, secure: true });
    expect(linkCookieOptions(new URL("https://notmiodiollc.com/"))).not.toHaveProperty("domain");
  });
});

describe("the 60-day credit notice", () => {
  const now = new Date("2027-02-01T13:00:00Z");
  const due = { org_id: "o1", cause: "program_end", credit_ids: ["c1"], balance_cents: 12_500, emails: ["owner@example.com", "two@example.com"] };
  const db = (list: unknown[]) => {
    const calls: { fn: string; args: unknown }[] = [];
    return { calls, client: { rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: fn === "credit_notices_due" ? list : null, error: null }; } } as never };
  };

  it("says how much is left and until when", () => {
    const mail = noticeEmail({ to: "a@example.com", cause: "program_end", cents: 12_500, endsAt: new Date("2027-04-03T13:00:00Z"), idempotencyKey: "k" });
    expect(mail.subject).toContain("April 3, 2027");
    expect(mail.text).toContain("$125.00");
  });

  it("emails every Owner, then sets a last day at least 60 days away", async () => {
    const { calls, client } = db([due]);
    const sent: Email[] = [];
    const result = await sendCreditNotices(client, now, async (m) => { sent.push(m); return { status: "sent", id: "1" } as never; });
    expect(result).toEqual({ sent: 1, waiting: 0 });
    expect(sent.map((m) => m.to)).toEqual(due.emails);
    const saved = calls.find((c) => c.fn === "credit_notice_sent")!.args as { p_credits: string[]; p_ends_at: string };
    expect(saved.p_credits).toEqual(["c1"]);
    expect((Date.parse(saved.p_ends_at) - now.getTime()) / 86_400_000).toBeGreaterThanOrEqual(60);
  });

  it("sets no last day when nobody could be told", async () => {
    for (const list of [[due], [{ ...due, emails: [] }]]) {
      const { calls, client } = db(list);
      const result = await sendCreditNotices(client, now, async () => ({ status: "failed" }) as never);
      expect(result).toEqual({ sent: 0, waiting: 1 });
      expect(calls.some((c) => c.fn === "credit_notice_sent")).toBe(false);
    }
  });
});

describe("the email after a code is dropped", () => {
  const notice = "If you stop using this code, someone else may take it.";
  const base = { to: "pat@example.test", idempotencyKey: "k" };

  it("names both codes and repeats the notice and the clean-up sentence", () => {
    const mail = codeEmail({ ...base, what: { change: "code", old: "growfast", code: "pat-new", notice } });
    expect(mail).toMatchObject({ to: "pat@example.test", subject: "Your MioDio referral code changed", idempotencyKey: "k" });
    for (const words of ["growfast", "pat-new", notice, CLEAN_UP]) {
      expect(mail.text).toContain(words);
      expect(mail.html).toContain(words);
    }
  });

  it("says the team's reason when a code is removed, and which code they have now", () => {
    const mail = codeEmail({ ...base, what: { change: "removed", code: "nike-deals", now: "pat-new", answer: "Nike <owns> this name." } });
    expect(mail.text).toContain("Nike <owns> this name.");
    expect(mail.text).toContain("Your referral code is now pat-new.");
    expect(mail.html).toContain("Nike &lt;owns&gt; this name.");
    expect(mail.text).not.toContain("only says what happened");   // that footer is for alerts
  });

  it("also goes to someone who is leaving", () => {
    const mail = codeEmail({ ...base, what: { change: "left", notice } });
    expect(mail.subject).toBe("You are closing your MioDio account");
    expect(mail.text).toContain(notice);
    expect(mail.text).toContain(CLEAN_UP);
  });
});
