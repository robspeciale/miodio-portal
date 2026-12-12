// Unit tests for the toolkit and the newsletter: link safety, the team's
// item form, click counting, the signed unsubscribe link, the newsletter
// email (escaping, unsubscribe link, mailing address), sending through
// Resend's batch API (a pretend fetch: nothing leaves this machine), the
// newsletter settings form, the Resend webhook's signature and events, and
// the new consent details on the subscribe form. No network, no database.
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { byCategory, destinationOf, openPath, readToolkitForm, safeHttpUrl } = await import("../src/lib/toolkit/rules");
const { readFrom, recordClick } = await import("../src/lib/toolkit/click");
const { makeUnsubscribeToken, readUnsubscribeToken, unsubscribeSecret } = await import("../src/lib/newsletter/token");
const { markdownToHtml, markdownToText, renderNewsletter } = await import("../src/lib/newsletter/render");
const { BATCH_ENDPOINT, sendNewsletter } = await import("../src/lib/newsletter/send");
const { addressOf, readSettingsForm } = await import("../src/lib/newsletter/settings");
const { readResendEvent, verifyResendSignature } = await import("../src/lib/newsletter/webhook");
const { parseCalculator, parseSubscribe } = await import("../src/lib/capture/validate");

const SECRET = "s".repeat(40);
const ID = "5b0e8f8e-1c2d-4a3b-9c8d-7e6f5a4b3c2d";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe("toolkit links", () => {
  it("only absolute http(s) links with a host pass", () => {
    expect(safeHttpUrl("https://tool.example/signup?ref=miodio")).toBe("https://tool.example/signup?ref=miodio");
    expect(safeHttpUrl("http://tool.example/")).toBe("http://tool.example/");
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "/home", "//evil.example", "ftp://x.example",
      "https://user:pass@x.example/", "", null, undefined, `https://x.example/${"a".repeat(2000)}`]) {
      expect(safeHttpUrl(bad)).toBeNull();
    }
  });

  it("the affiliate link wins over the plain one; a bad affiliate link falls back", () => {
    expect(destinationOf({ url: "https://a.example/", affiliate_url: "https://b.example/?ref=1" })).toBe("https://b.example/?ref=1");
    expect(destinationOf({ url: "https://a.example/", affiliate_url: "javascript:x" })).toBe("https://a.example/");
    expect(destinationOf({ url: null, affiliate_url: null })).toBeNull();
  });

  it("links point at the counting route, tagged by where the click happened", () => {
    expect(openPath(ID, "site")).toBe(`/api/toolkit/open/${ID}?from=site`);
    expect(readFrom("site")).toBe("site");
    expect(readFrom("anything")).toBe("portal");
    expect(readFrom(null)).toBe("portal");
  });

  it("groups by category in order, uncategorised last", () => {
    const groups = byCategory([{ category: null, n: 1 }, { category: "Sales", n: 2 }, { category: "AI", n: 3 }, { category: "Sales", n: 4 }]);
    expect(groups.map(([c, items]) => [c, items.map((i) => i.n)])).toEqual([["Sales", [2, 4]], ["AI", [3]], ["", [1]]]);
  });
});

describe("toolkit team form", () => {
  const ok = { slug: "lead-replies", title: "Lead reply templates", kind: "template", audience: "lead", category: "Sales",
    url: "https://docs.example/x", affiliate_url: "", summary: "", position: "3" };

  it("reads a good form", () => {
    expect(readToolkitForm(form(ok))).toEqual({ slug: "lead-replies", title: "Lead reply templates", summary: null, kind: "template",
      category: "Sales", url: "https://docs.example/x", affiliate_url: null, audience: "lead", position: 3 });
  });

  it("refuses bad slugs, kinds, audiences, plain http, odd links, and items with no link", () => {
    for (const change of [{ slug: "Bad Slug" }, { kind: "video" }, { audience: "everyone" }, { url: "http://docs.example/x" },
      { url: "javascript:alert(1)" }, { url: "", affiliate_url: "" }, { position: "-1" }, { position: "1.5" }, { title: "" },
      { category: "x".repeat(61) }]) {
      expect(readToolkitForm(form({ ...ok, ...change }))).toBeNull();
    }
  });
});

describe("counting clicks", () => {
  const click = { itemId: ID, userId: null, orgId: null, from: "site" as const, ip: "203.0.113.9" };
  const fakeDb = (allowed: boolean, insertError: unknown = null) => {
    const insert = vi.fn(async () => ({ error: insertError }));
    const rpc = vi.fn(async () => ({ data: allowed, error: null }));
    return { db: { rpc, from: vi.fn(() => ({ insert })) }, insert, rpc };
  };

  it("saves the item, who and where, never the IP", async () => {
    const { db, insert, rpc } = fakeDb(true);
    expect(await recordClick(db as never, click)).toBe(true);
    expect(insert).toHaveBeenCalledWith({ toolkit_item_id: ID, user_id: null, org_id: null, page: "site" });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("203.0.113.9");
    expect(JSON.stringify(insert.mock.calls)).not.toContain("203.0.113.9");
  });

  it("over the rate limit, or on an error, the click is not counted and nothing throws", async () => {
    const limited = fakeDb(false);
    expect(await recordClick(limited.db as never, click)).toBe(false);
    expect(limited.insert).not.toHaveBeenCalled();
    expect(await recordClick(fakeDb(true, { code: "42501" }).db as never, click)).toBe(false);
    const broken = { rpc: async () => { throw new Error("down"); }, from: () => ({}) };
    expect(await recordClick(broken as never, click)).toBe(false);
  });
});

describe("unsubscribe link", () => {
  it("round-trips the contact id and reveals no email", () => {
    const token = makeUnsubscribeToken(ID, SECRET);
    expect(token).toMatch(/^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/);
    expect(readUnsubscribeToken(token, SECRET)).toBe(ID);
  });

  it("refuses a changed id, a changed signature, another secret, and junk", () => {
    const token = makeUnsubscribeToken(ID, SECRET);
    const otherId = makeUnsubscribeToken("00000000-0000-4000-8000-000000000001", SECRET).split(".")[0];
    expect(readUnsubscribeToken(`${otherId}.${token.split(".")[1]}`, SECRET)).toBeNull();
    const [idPart, sig] = token.split(".");
    expect(readUnsubscribeToken(`${idPart}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`, SECRET)).toBeNull();
    // The last character carries 2 spare bits: another spelling of the same bytes is refused too.
    const spare = String.fromCharCode(sig.charCodeAt(42) ^ 1);
    if (/[A-Za-z0-9_-]/.test(spare)) expect(readUnsubscribeToken(`${idPart}.${sig.slice(0, 42)}${spare}`, SECRET)).toBeNull();
    expect(readUnsubscribeToken(token, "t".repeat(40))).toBeNull();
    for (const bad of ["", "abc", `${token}x`, token.toUpperCase()]) expect(readUnsubscribeToken(bad, SECRET)).toBeNull();
  });

  it("needs a secret of at least 32 characters", () => {
    expect(unsubscribeSecret({ NEWSLETTER_UNSUBSCRIBE_SECRET: SECRET })).toBe(SECRET);
    expect(unsubscribeSecret({ NEWSLETTER_UNSUBSCRIBE_SECRET: "short" })).toBeNull();
    expect(unsubscribeSecret({})).toBeNull();
  });
});

describe("newsletter email", () => {
  it("escapes everything typed, and allows only small markdown with http(s) links", () => {
    const html = markdownToHtml('# Hi <b>\n\nSee **this** and [our site](https://miodiollc.com/?a=1&b=2).\n\n- one\n- <script>x</script>\n\n[bad](javascript:alert(1))');
    expect(html).toContain("<h2");
    expect(html).toContain("Hi &lt;b&gt;");
    expect(html).toContain("<strong>this</strong>");
    expect(html).toContain('<a href="https://miodiollc.com/?a=1&amp;b=2"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript');
    expect(markdownToText("# Title\n\n[site](https://a.example) **b**")).toBe("Title\n\nsite (https://a.example) b");
  });

  it("every email ends with the unsubscribe link and the mailing address, in HTML and text", () => {
    const { html, text } = renderNewsletter({ subject: "News <1>", body: "Hello", unsubscribeUrl: "https://app.example/unsubscribe/t",
      mailingAddress: "MioDio LLC\n1 Main St\nTown, ST 00000" });
    expect(html).toContain('href="https://app.example/unsubscribe/t"');
    expect(html).toContain("1 Main St");
    expect(html).toContain("News &lt;1&gt;");
    expect(text).toContain("Unsubscribe: https://app.example/unsubscribe/t");
    expect(text).toContain("Town, ST 00000");
  });
});

// A pretend database for sendNewsletter: just enough of Supabase's query
// builder (from, select, update, eq, order, range, maybeSingle).
function fakeDb(opts: { mailing?: string; status?: string; subscribers?: { id: string; email: string }[] } = {}) {
  const issue = { id: ID, subject: "December news", body: "Hello **all**", status: opts.status ?? "draft" } as Record<string, unknown>;
  const subscribers = opts.subscribers ?? [];
  const updates: Record<string, unknown>[] = [];
  const settings = { from_address: "MioDio <news@news.miodiollc.com>", reply_to: "sales@miodiollc.com", mailing_address: opts.mailing ?? "MioDio LLC, 1 Main St" };
  const db = {
    from(table: string) {
      const filters: [string, unknown][] = [];
      let patch: Record<string, unknown> | null = null;
      let range: [number, number] = [0, 999];
      const builder = {
        select: () => builder,
        update: (p: Record<string, unknown>) => { patch = p; return builder; },
        eq: (col: string, val: unknown) => { filters.push([col, val]); return builder; },
        order: () => builder,
        range: (a: number, b: number) => { range = [a, b]; return builder; },
        maybeSingle: async () => ({ data: table === "settings" ? { value: settings } : null, error: null }),
        then(resolve: (v: unknown) => void) {
          if (table === "subscribers") return resolve({ data: subscribers.slice(range[0], range[1] + 1), error: null });
          if (table === "newsletter_issues" && patch) {
            const matches = filters.every(([c, v]) => issue[c] === v);
            if (matches) { Object.assign(issue, patch); updates.push(patch); }
            return resolve({ data: matches ? [issue] : [], error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return builder;
    },
  };
  return { db, issue, updates };
}

const people = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, email: `p${i + 1}@example.test`,
}));
const env = { RESEND_API_KEY: "re_test_key", NEWSLETTER_UNSUBSCRIBE_SECRET: SECRET };
const deps = (db: unknown, fetchFn: typeof fetch, e: Record<string, string | undefined> = env) => ({
  db: db as never, fetchFn, sleep: vi.fn(async () => {}), env: e, portalUrl: (p: string) => `https://app.example${p}`,
});
const okFetch = () => vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));

describe("sending a newsletter", () => {
  it("sends in batches of 100 with retry keys, unsubscribe headers and the newsletter sender", async () => {
    const { db, issue } = fakeDb({ subscribers: people(250) });
    const fetchFn = okFetch();
    const outcome = await sendNewsletter(ID, "user-1", deps(db, fetchFn));
    expect(outcome).toEqual({ result: "sent", recipients: 250, sent: 250, failed: 0 });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(BATCH_ENDPOINT);
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_key");
    expect(fetchFn.mock.calls.map(([, i]) => (i?.headers as Record<string, string>)["Idempotency-Key"]))
      .toEqual([`newsletter/${ID}/0`, `newsletter/${ID}/1`, `newsletter/${ID}/2`]);
    const batch = JSON.parse(String(init?.body));
    expect(batch).toHaveLength(100);
    const first = batch[0];
    expect(first.from).toBe("MioDio <news@news.miodiollc.com>");
    expect(first.from).not.toMatch(/@e\.miodiollc\.com/); // never the transactional subdomain
    expect(first.to).toEqual(["p1@example.test"]);
    expect(first.reply_to).toBe("sales@miodiollc.com");
    const token = makeUnsubscribeToken(people(1)[0].id, SECRET);
    expect(first.headers).toEqual({
      "List-Unsubscribe": `<https://app.example/api/newsletter/unsubscribe/${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(first.text).toContain(`https://app.example/unsubscribe/${token}`);
    expect(first.text).toContain("MioDio LLC, 1 Main St");
    expect(first.html).toContain(`https://app.example/unsubscribe/${token}`);
    // Each person gets their own link, never someone else's.
    expect(batch[1].text).not.toContain(token);
    expect(issue).toMatchObject({ status: "sent", sent_by: "user-1", recipient_count: 250, sent_count: 250, failed_count: 0 });
  });

  it("refuses without a mailing address, a key or the unsubscribe secret, and leaves the draft alone", async () => {
    for (const [opts, e, result] of [
      [{ mailing: "  " }, env, "needsAddress"],
      [{}, { NEWSLETTER_UNSUBSCRIBE_SECRET: SECRET }, "notConfigured"],
      [{}, { RESEND_API_KEY: "re_test_key" }, "notConfigured"],
    ] as const) {
      const { db, issue } = fakeDb({ ...opts, subscribers: people(2) });
      const fetchFn = okFetch();
      expect(await sendNewsletter(ID, "u", deps(db, fetchFn, e))).toEqual({ result });
      expect(fetchFn).not.toHaveBeenCalled();
      expect(issue.status).toBe("draft");
    }
  });

  it("never sends an issue twice", async () => {
    const { db } = fakeDb({ status: "sent", subscribers: people(2) });
    const fetchFn = okFetch();
    expect(await sendNewsletter(ID, "u", deps(db, fetchFn))).toEqual({ result: "alreadySent" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("with nobody on the list, puts the draft back", async () => {
    const { db, issue } = fakeDb({ subscribers: [] });
    expect(await sendNewsletter(ID, "u", deps(db, okFetch()))).toEqual({ result: "noSubscribers" });
    expect(issue.status).toBe("draft");
  });

  it("counts a refused or unreachable batch as failed and keeps going; all failed = failed", async () => {
    const { db, issue } = fakeDb({ subscribers: people(150) });
    let call = 0;
    const flaky = vi.fn<typeof fetch>(async () => {
      call += 1;
      if (call === 1) return new Response("{}", { status: 422 });
      return new Response("{}", { status: 200 });
    });
    expect(await sendNewsletter(ID, "u", deps(db, flaky))).toEqual({ result: "sent", recipients: 150, sent: 50, failed: 100 });
    expect(issue.status).toBe("sent");

    const down = fakeDb({ subscribers: people(3) });
    const offline = vi.fn<typeof fetch>(async () => { throw new Error("offline"); });
    expect(await sendNewsletter(ID, "u", deps(down.db, offline))).toEqual({ result: "failed", recipients: 3, sent: 0, failed: 3 });
    expect(down.issue.status).toBe("failed");
  });
});

describe("newsletter settings form", () => {
  const ok = { from_address: "MioDio <news@news.miodiollc.com>", reply_to: "sales@miodiollc.com", mailing_address: "MioDio LLC\n1 Main St, Town" };
  it("accepts a sender on the newsletter subdomain and a real-looking address", () => {
    expect(readSettingsForm(form(ok))).toEqual(ok);
    expect(addressOf("MioDio <News@N.example>")).toBe("news@n.example");
  });
  it("refuses the transactional subdomain, a bad address, header tricks and a missing mailing address", () => {
    for (const change of [{ from_address: "MioDio <alerts@e.miodiollc.com>" }, { from_address: "not an address" },
      { from_address: "MioDio <a@b.example>\nBcc: x@y.example" }, { reply_to: "nope" }, { mailing_address: "" },
      { mailing_address: "x".repeat(301) }]) {
      expect(readSettingsForm(form({ ...ok, ...change }))).toBeNull();
    }
  });
});

describe("Resend webhook", () => {
  const key = Buffer.from("resend-test-secret-bytes").toString("base64");
  const secret = `whsec_${key}`;
  const now = 1_800_000_000;
  const sign = (id: string, ts: number, body: string) =>
    `v1,${createHmac("sha256", Buffer.from(key, "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
  const body = JSON.stringify({ type: "email.complained", data: { to: ["Ana@Example.test"] } });

  it("accepts only Resend's signature over the exact body, within 5 minutes", () => {
    const h = { id: "msg_1", timestamp: String(now), signature: sign("msg_1", now, body) };
    expect(verifyResendSignature(body, h, secret, now)).toBe(true);
    expect(verifyResendSignature(body, { ...h, signature: `v1,bad ${h.signature}` }, secret, now)).toBe(true); // rotation: any listed one
    expect(verifyResendSignature(`${body} `, h, secret, now)).toBe(false);
    expect(verifyResendSignature(body, h, "whsec_b3RoZXI=", now)).toBe(false);
    expect(verifyResendSignature(body, h, secret, now + 301)).toBe(false);
    expect(verifyResendSignature(body, { ...h, id: "msg_2" }, secret, now)).toBe(false);
    expect(verifyResendSignature(body, { ...h, signature: null }, secret, now)).toBe(false);
    expect(verifyResendSignature(body, h, undefined, now)).toBe(false);
  });

  it("reads hard bounces, complaints and unsubscribes; ignores the rest", () => {
    const ev = (o: unknown) => readResendEvent(JSON.stringify(o));
    expect(readResendEvent(body)).toEqual({ type: "email.complained", email: "ana@example.test", status: "complained" });
    expect(ev({ type: "email.bounced", data: { to: ["a@x.test"], bounce: { type: "Permanent" } } })?.status).toBe("bounced");
    expect(ev({ type: "email.bounced", data: { to: ["a@x.test"], bounce: { type: "Temporary" } } })?.status).toBeNull();
    expect(ev({ type: "contact.updated", data: { email: "a@x.test", unsubscribed: true } })?.status).toBe("unsubscribed");
    expect(ev({ type: "contact.updated", data: { email: "a@x.test", unsubscribed: false } })?.status).toBeNull();
    expect(ev({ type: "email.delivered", data: { to: ["a@x.test"] } })?.status).toBeNull();
    expect(readResendEvent("not json")).toBeNull();
    expect(ev({ data: {} })).toBeNull();
  });
});

describe("consent details on the signup forms", () => {
  const ok = { email: "ana@example.com", consent: true, consentVersion: "2026-12-v1", turnstileToken: "TOKEN" };
  it("stores what was shown: pre-ticked or not, and the country", () => {
    expect(parseSubscribe({ ...ok, consentPrechecked: true, country: "us", source: "exit_offer" }))
      .toMatchObject({ prechecked: true, country: "US", source: "exit_offer" });
    expect(parseSubscribe({ ...ok, consentPrechecked: "yes" })).toBeNull();
    expect(parseSubscribe({ ...ok, country: "USA" })).toBeNull();
    const calc = { email: "ana@example.com", inputs: {}, annualCostCents: 1, turnstileToken: "TOKEN" };
    expect(parseCalculator({ ...calc, newsletter: true, consentVersion: "v1", consentPrechecked: false, country: "DE" })?.newsletter)
      .toEqual({ consentVersion: "v1", prechecked: false, country: "DE" });
  });
});
