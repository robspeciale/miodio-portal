// Unit tests for the help center (src/lib/help/*, src/app/api/help/*), with
// the database pretend (no network). Who may read and write which pages is
// tested against a real database in tests/db/help.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The public API's database client: records what it was asked, answers
// with the rows a test sets.
const calls: { kind: string; args: unknown[] }[] = [];
let rows: unknown = [];
let created: { url: string; key: string } | null = null;
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => {
    created = { url, key };
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) chain[m] = (...args: unknown[]) => (calls.push({ kind: m, args }), chain);
    chain.maybeSingle = async () => ({ data: rows, error: null });
    return {
      rpc: async (...args: unknown[]) => (calls.push({ kind: "rpc", args }), { data: rows, error: null }),
      from: (...args: unknown[]) => (calls.push({ kind: "from", args }), chain),
    };
  },
}));
// The server actions' sign-in and redirect.
const updates: unknown[] = [];
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); },
}));
vi.mock("../src/lib/auth/session", () => ({
  getAuth: async () => ({
    supabase: {
      from: () => ({
        update: (row: unknown) => (updates.push(row), {
          eq: () => ({ select: async () => ({ data: [{ id: "x" }], error: null }) }),
        }),
      }),
    },
  }),
}));
vi.mock("../src/i18n/request", () => ({ locales: ["en"] }));

import { excerpt, parseInline, parseMarkdown, plainText, safeHref } from "../src/lib/help/markdown";
import { errorFor, readNotices } from "../src/lib/help/notices";
import { GET as listRoute } from "../src/app/api/help/route";
import { GET as articleRoute } from "../src/app/api/help/[slug]/route";
import { saveHelpArticle } from "../src/lib/help/actions";

describe("the Markdown reader", () => {
  it("reads headings, paragraphs and both kinds of lists", () => {
    const blocks = parseMarkdown("# Title\n\nFirst line\nsame paragraph.\n\n- one\n- two\n  more of two\n\n1. step\n2. next\n### Small");
    expect(blocks).toEqual([
      { t: "heading", level: 2, c: [{ t: "text", v: "Title" }] },
      { t: "paragraph", c: [{ t: "text", v: "First line same paragraph." }] },
      { t: "list", ordered: false, items: [[{ t: "text", v: "one" }], [{ t: "text", v: "two more of two" }]] },
      { t: "list", ordered: true, items: [[{ t: "text", v: "step" }], [{ t: "text", v: "next" }]] },
      { t: "heading", level: 3, c: [{ t: "text", v: "Small" }] },
    ]);
  });

  it("reads bold, italic, code and links", () => {
    expect(parseInline("A **bold _mix_** and _it_ and `x<y` [site](https://miodiollc.com)")).toEqual([
      { t: "text", v: "A " },
      { t: "strong", c: [{ t: "text", v: "bold " }, { t: "em", c: [{ t: "text", v: "mix" }] }] },
      { t: "text", v: " and " },
      { t: "em", c: [{ t: "text", v: "it" }] },
      { t: "text", v: " and " },
      { t: "code", v: "x<y" },
      { t: "text", v: " " },
      { t: "link", href: "https://miodiollc.com", c: [{ t: "text", v: "site" }] },
    ]);
    // Underscores inside a word are not italics.
    expect(parseInline("snake_case_name")).toEqual([{ t: "text", v: "snake_case_name" }]);
  });

  it("never keeps a dangerous link, and HTML stays plain text", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://plain.example", "//evil.example", "vbscript:x"]) {
      expect(safeHref(bad), bad).toBeNull();
      // The words stay; no link piece is made.
      expect(parseInline(`[click](${bad})`).every((p) => p.t === "text")).toBe(true);
    }
    expect(safeHref("/billing")).toBe("/billing");
    expect(safeHref("mailto:sales@miodiollc.com")).toBe("mailto:sales@miodiollc.com");
    // Raw HTML is just text pieces: the React side escapes them.
    expect(parseMarkdown("<script>alert(1)</script>")).toEqual([
      { t: "paragraph", c: [{ t: "text", v: "<script>alert(1)</script>" }] },
    ]);
  });

  it("gives the plain words and a short excerpt", () => {
    expect(plainText("## Paying\n\nOpen **Billing**.\n\n- Card\n- Bank")).toBe("Paying\nOpen Billing.\n- Card\n- Bank");
    const long = excerpt("word ".repeat(100), 40);
    expect(long.length).toBeLessThanOrEqual(43);
    expect(long.endsWith("...")).toBe(true);
    expect(excerpt("Short.")).toBe("Short.");
  });
});

describe("the editor's notices", () => {
  it("shows only known keys and maps database errors", () => {
    expect(readNotices({ ok: "saved", error: "<b>hi</b>" })).toEqual({ ok: "saved", error: undefined });
    expect(errorFor({ code: "23505" })).toBe("slugTaken");
    expect(errorFor({ code: "42501" })).toBe("notAllowed");
    expect(errorFor({ code: "23514" })).toBe("invalid");
    expect(errorFor(null)).toBe("generic");
  });
});

describe("saving a page", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const go = async (f: FormData) => {
    try { await saveHelpArticle(f); } catch (e) { return (e as { to: string }).to; }
    return null;
  };
  const ID = "a0000000-0000-4000-8000-00000000000a";

  beforeEach(() => { updates.length = 0; });

  it("refuses a bad slug, audience or language before touching the database", async () => {
    const base = { id: ID, slug: "pay-an-invoice", title: "Pay", audience: "client", language: "en", body: "x" };
    for (const bad of [{ slug: "Bad Slug" }, { audience: "everyone" }, { language: "xx" }, { title: "" }]) {
      expect(await go(form({ ...base, ...bad }))).toBe(`/team/content/help/${ID}?error=invalid`);
    }
    expect(updates).toEqual([]);
  });

  it("saves the fields and clears the starter mark", async () => {
    const to = await go(form({ id: ID, slug: "pay-an-invoice", title: "Pay", audience: "client", language: "en", body: "a\r\nb" }));
    expect(to).toBe(`/team/content/help/${ID}?ok=saved`);
    expect(updates).toEqual([{ slug: "pay-an-invoice", title: "Pay", language: "en", audience: "client", body: "a\nb", starter: false }]);
  });
});

describe("the public help API (GET /api/help)", () => {
  beforeEach(() => {
    calls.length = 0;
    created = null;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable";
    process.env.SUPABASE_SECRET_KEY = "secret-never-used";
  });

  it("searches public pages only, signed out with the publishable key", async () => {
    rows = [{ slug: "turn-on-two-factor", title: "How to turn on two-factor", body: "Open **Security**.", rank: 0.5 }];
    const res = await listRoute(new Request("https://app.example/api/help?q=two%20factor&lang=en", {
      headers: { origin: "https://miodiollc.com" },
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true, articles: [{ slug: "turn-on-two-factor", title: "How to turn on two-factor", excerpt: "Open Security." }],
    });
    expect(created).toEqual({ url: "https://db.example", key: "publishable" });
    expect(calls).toEqual([{ kind: "rpc", args: ["search_help_articles",
      { p_query: "two factor", p_language: "en", p_audiences: ["public"], p_limit: 50 }] }]);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://miodiollc.com");
  });

  it("an unknown language falls back to English", async () => {
    rows = [];
    await listRoute(new Request("https://app.example/api/help?lang=zz"));
    expect((calls[0].args[1] as { p_language: string }).p_language).toBe("en");
  });

  it("one page: published, public, this language; 404 otherwise", async () => {
    rows = { slug: "turn-on-two-factor", title: "T", body: "# Hi", updated_at: "2026-12-12T00:00:00Z" };
    const ok = await articleRoute(new Request("https://app.example/api/help/turn-on-two-factor"),
      { params: Promise.resolve({ slug: "turn-on-two-factor" }) });
    expect(await ok.json()).toEqual({
      ok: true, article: { slug: "turn-on-two-factor", title: "T", markdown: "# Hi", updatedAt: "2026-12-12T00:00:00Z" },
    });
    expect(calls).toContainEqual({ kind: "eq", args: ["audience", "public"] });
    expect(calls).toContainEqual({ kind: "eq", args: ["published", true] });

    rows = null;
    const missing = await articleRoute(new Request("https://app.example/api/help/nope"), { params: Promise.resolve({ slug: "nope" }) });
    expect(missing.status).toBe(404);
    // A malformed slug never reaches the database.
    calls.length = 0;
    const bad = await articleRoute(new Request("https://app.example/api/help/x"), { params: Promise.resolve({ slug: "../etc" }) });
    expect(bad.status).toBe(404);
    expect(calls).toEqual([]);
  });
});
