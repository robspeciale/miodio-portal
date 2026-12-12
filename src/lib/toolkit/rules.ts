// Small, pure rules for the free toolkit, kept apart so they can be tested
// on their own (tests/toolkit.test.ts) and used by pages, actions and routes.
//
// No database and no outside calls here.

export const AUDIENCES = ["public", "lead", "client"] as const;
export type Audience = (typeof AUDIENCES)[number];

export const KINDS = ["template", "automation", "tool_link"] as const;
export type Kind = (typeof KINDS)[number];

// One toolkit item as the screens and the public API use it.
export type ToolkitItem = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  kind: Kind;
  category: string | null;
  url: string | null;
  affiliate_url: string | null;
  audience: Audience;
  published: boolean;
  position: number;
};

// The address a click on an item goes to: the affiliate link when there is
// one (that is how MioDio earns from it), else the plain link. Only an
// absolute http(s) address with a host is accepted; anything else
// ("javascript:", "data:", a relative path, a typo) gives null, so the
// redirect route can never send a visitor somewhere odd. The database also
// only stores https:// links (migration 20261208000500).
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value || value.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname || url.username || url.password) return null; // no "user:pass@" tricks
  return url.toString();
}

export function destinationOf(item: Pick<ToolkitItem, "url" | "affiliate_url">): string | null {
  return safeHttpUrl(item.affiliate_url) ?? safeHttpUrl(item.url);
}

// The portal link that records the click, then sends the visitor on
// (src/app/api/toolkit/open/[id]/route.ts). "from" says where the click
// happened: the portal's toolkit page or the marketing site.
export function openPath(id: string, from: "portal" | "site"): string {
  return `/api/toolkit/open/${id}?from=${from}`;
}

// Groups items by category for the toolkit pages, keeping the order the
// items came in (by position). Items without a category go last, under "".
export function byCategory<T extends { category: string | null }>(items: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = item.category ?? "";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : 0));
}

// ---------------------------------------------------------------------------
// The team's add/edit form (Content > Toolkit). Strict, like every form.
// ---------------------------------------------------------------------------
export type ToolkitForm = {
  slug: string;
  title: string;
  summary: string | null;
  kind: Kind;
  category: string | null;
  url: string | null;
  affiliate_url: string | null;
  audience: Audience;
  position: number;
};

// Reads the form; null = something is off (the page shows "check the form").
// Links must be https:// (the database's own rule); at least one is needed,
// because an item nobody can open is of no use.
export function readToolkitForm(form: FormData): ToolkitForm | null {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const slug = text("slug").toLowerCase();
  const title = text("title");
  const summary = text("summary");
  const kind = text("kind") as Kind;
  const category = text("category");
  const url = text("url");
  const affiliate = text("affiliate_url");
  const audience = text("audience") as Audience;
  const position = Number(text("position") || "0");

  if (!/^[a-z0-9-]{1,80}$/.test(slug) || !title || title.length > 200 || summary.length > 500) return null;
  if (!KINDS.includes(kind) || !AUDIENCES.includes(audience) || category.length > 60) return null;
  if (!Number.isInteger(position) || position < 0 || position > 10000) return null;
  const httpsOnly = (v: string) => !v || (v.startsWith("https://") && safeHttpUrl(v) !== null);
  if (!httpsOnly(url) || !httpsOnly(affiliate) || (!url && !affiliate)) return null;

  return {
    slug, title, summary: summary || null, kind, category: category || null,
    url: url || null, affiliate_url: affiliate || null, audience, position,
  };
}
