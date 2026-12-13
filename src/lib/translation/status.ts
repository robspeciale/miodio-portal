// Works out, for one language, which screen texts and help pages are
// missing, out of date, waiting for review or done.
//
// "Out of date" means the English changed after the translation was made:
// every translation keeps a SHA-256 hash of the English it came from
// (ui_translations.source_hash, help_articles.source_hash, and for the texts
// in messages/<language>.json the file src/i18n/sources/<language>.json,
// written by scripts/i18n-sources.mjs). When the English no longer hashes to
// it, the translation needs a look.
//
// No server-only import: pure code, used by the page and the tests.
import { checkTranslation } from "./icu";
import { sourceHash, type FlatMessages } from "./tree";

// The live state of one text (what a Spanish reader sees now):
//   missing   no usable translation: the English shows
//   outdated  a translation shows, but the English changed since
//   done      an up-to-date translation shows
export type LiveState = "missing" | "outdated" | "done";

export type UiRow = {
  key: string; text: string; source_text: string; source_hash: string;
  status: "draft" | "approved"; ai_drafted: boolean; updated_at: string;
};

export type UiItem = {
  key: string;
  namespace: string;          // the first part of the key ("client")
  english: string;
  hash: string;               // hash of the English now
  state: LiveState;
  live: string | null;        // the translation shown now, if any
  from: "database" | "file" | null;
  draft: UiRow | null;        // a draft waiting for review, if any
  draftOutdated: boolean;     // the draft was made from older English
};

// One entry per English key, in en.json's order.
//   english  messages/en.json, flat
//   file     messages/<language>.json, flat
//   sources  src/i18n/sources/<language>.json: key -> hash of the English
//            each file text was written from
//   rows     every ui_translations row of the language
export function uiStatus(english: FlatMessages, file: FlatMessages, sources: Record<string, string>,
  rows: UiRow[]): UiItem[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return Object.entries(english).map(([key, en]) => {
    const hash = sourceHash(en);
    const row = byKey.get(key) ?? null;
    const approved = row?.status === "approved" && checkTranslation(en, row.text).ok ? row : null;
    const fileText = file[key] && checkTranslation(en, file[key]).ok ? file[key] : null;
    let state: LiveState = "missing";
    let live: string | null = null;
    let from: UiItem["from"] = null;
    if (approved) {
      // An approved database row wins over the file (src/i18n/messages.ts).
      live = approved.text; from = "database";
      state = approved.source_hash === hash ? "done" : "outdated";
    } else if (fileText) {
      live = fileText; from = "file";
      state = sources[key] === hash ? "done" : "outdated";
    }
    const draft = row?.status === "draft" ? row : null;
    return {
      key, namespace: key.split(".")[0], english: en, hash, state, live, from,
      draft, draftOutdated: !!draft && draft.source_hash !== hash,
    };
  });
}

// Counts per namespace, for the overview list.
export type NamespaceCount = { namespace: string; total: number; missing: number; outdated: number; review: number };
export function countByNamespace(items: UiItem[]): NamespaceCount[] {
  const out = new Map<string, NamespaceCount>();
  for (const i of items) {
    const c = out.get(i.namespace) ?? { namespace: i.namespace, total: 0, missing: 0, outdated: 0, review: 0 };
    c.total++;
    if (i.state === "missing") c.missing++;
    if (i.state === "outdated") c.outdated++;
    if (i.draft) c.review++;
    out.set(i.namespace, c);
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------
// Help pages
// ---------------------------------------------------------------------

export type HelpRow = {
  id: string; slug: string; language: string; audience: string; title: string; body: string;
  published: boolean; source_hash: string | null;
};

// The hash of an English help page: its title, a blank line, its text.
export const helpSourceHash = (page: { title: string; body: string }) => sourceHash(`${page.title}\n\n${page.body}`);

// missing   no page in the language (readers get the English page)
// review    a translated draft waits for approval (not published)
// outdated  published, but the English page changed since
// done      published and up to date
export type HelpState = "missing" | "review" | "outdated" | "done";
export type HelpItem = { english: HelpRow; translated: HelpRow | null; hash: string; state: HelpState };

export function helpStatus(rows: HelpRow[], locale: string): HelpItem[] {
  const translated = new Map(rows.filter((r) => r.language === locale).map((r) => [r.slug, r]));
  return rows.filter((r) => r.language === "en").map((english) => {
    const hash = helpSourceHash(english);
    const t = translated.get(english.slug) ?? null;
    const state: HelpState = !t ? "missing" : !t.published ? "review" : t.source_hash === hash ? "done" : "outdated";
    return { english, translated: t, hash, state };
  });
}
