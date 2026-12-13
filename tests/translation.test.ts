// Unit tests for the translation workflow (src/lib/translation, src/i18n),
// with the database and the AI pretend (no network):
//   * the placeholder / plural / select / tag check on a translation;
//   * the fallback: a missing or broken translation shows the English, and
//     approved database rows are laid over the file;
//   * out-of-date detection for screen texts and help pages;
//   * the AI draft: placeholders and the price guard are checked, failures
//     are asked once more, a price failure is audited, a pause drafts nothing;
//   * messages/es.json has no stray keys and every text in it is usable.
// Who may read and write translations is tested against a real database in
// tests/db/translations.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";

vi.mock("server-only", () => ({}));
// The database client src/i18n/messages.ts reads approved rows with.
let dbAnswer: { data: unknown; error: unknown } = { data: [], error: null };
let dbReads = 0;
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      then: (resolve: (v: unknown) => void) => { dbReads++; resolve(dbAnswer); },
    };
    return { from: () => chain };
  },
}));

import en from "../messages/en.json";
import es from "../messages/es.json";
import esSources from "../src/i18n/sources/es.json";
import { checkTranslation } from "../src/lib/translation/icu";
import { buildMessages, flatten, sourceHash, unflatten, type MessageTree } from "../src/lib/translation/tree";
import { countByNamespace, helpSourceHash, helpStatus, uiStatus, type HelpRow, type UiRow } from "../src/lib/translation/status";
import { buildInstructions, parseAnswer, translateItems, type TranslateDeps } from "../src/lib/translation/ai";
import { clearMessagesCache, loadMessages } from "../src/i18n/messages";
import type { RunAiJobResult } from "../src/lib/ai/run";

const EN = flatten(en as MessageTree);
const ES = flatten(es as MessageTree);

describe("checkTranslation: the moving parts survive", () => {
  it("accepts plain text and kept placeholders", () => {
    expect(checkTranslation("Save", "Guardar")).toEqual({ ok: true });
    expect(checkTranslation("Hello {name}, due {date}", "Hola {name}, vence {date}")).toEqual({ ok: true });
    // Order may change with the language.
    expect(checkTranslation("{a} of {b}", "de {b}: {a}")).toEqual({ ok: true });
  });

  it("refuses a renamed, dropped or added placeholder", () => {
    expect(checkTranslation("Hello {name}", "Hola {nombre}")).toMatchObject({ ok: false, problem: "placeholders" });
    expect(checkTranslation("Hello {name}", "Hola")).toMatchObject({ ok: false, problem: "placeholders" });
    expect(checkTranslation("Hello", "Hola {name}")).toMatchObject({ ok: false, problem: "placeholders" });
  });

  it("refuses text the message format cannot read", () => {
    expect(checkTranslation("Hello {name}", "Hola {name")).toMatchObject({ ok: false, problem: "unreadable" });
  });

  it("plurals: keeps the variable and an 'other' case; the language may change the other cases", () => {
    const src = "{count, plural, =0 {No files} one {# file} other {# files}}";
    expect(checkTranslation(src, "{count, plural, =0 {Sin archivos} one {# archivo} other {# archivos}}")).toEqual({ ok: true });
    expect(checkTranslation(src, "{count, plural, =0 {Sin archivos} one {# archivo} many {# archivos} other {# archivos}}"))
      .toEqual({ ok: true });
    expect(checkTranslation(src, "{count, plural, =0 {Sin archivos} one {# archivo}}")).toMatchObject({ ok: false });
    expect(checkTranslation(src, "{count, plural, one {# archivo} other {# archivos}}")).toMatchObject({ ok: false, problem: "plural" });
    expect(checkTranslation(src, "{total, plural, =0 {Sin} one {#} other {#}}")).toMatchObject({ ok: false, problem: "placeholders" });
    // A plain argument in place of the plural is refused too.
    expect(checkTranslation(src, "{count} archivos")).toMatchObject({ ok: false, problem: "placeholders" });
  });

  it("selects keep exactly their cases; tags and nested arguments are checked", () => {
    const src = "{kind, select, card {Card} bank {Bank} other {Other}}";
    expect(checkTranslation(src, "{kind, select, card {Tarjeta} bank {Banco} other {Otro}}")).toEqual({ ok: true });
    expect(checkTranslation(src, "{kind, select, tarjeta {Tarjeta} bank {Banco} other {Otro}}"))
      .toMatchObject({ ok: false, problem: "select" });
    expect(checkTranslation("Read <b>{title}</b>", "Lee <b>{title}</b>")).toEqual({ ok: true });
    expect(checkTranslation("Read <b>{title}</b>", "Lee {title}")).toMatchObject({ ok: false, problem: "placeholders" });
    expect(checkTranslation("{n, plural, one {# by {who}} other {# by {who}}}", "{n, plural, one {# de {quien}} other {# de {quien}}}"))
      .toMatchObject({ ok: false, problem: "placeholders" });
  });
});

describe("fallback to English", () => {
  const english = { a: { hello: "Hello {name}", bye: "Bye" }, b: { count: "{n, plural, one {# day} other {# days}}" } };

  it("a missing key shows the English; a translated one shows the translation", () => {
    const m = buildMessages(english, { "a.hello": "Hola {name}" });
    expect(m).toEqual({ a: { hello: "Hola {name}", bye: "Bye" }, b: { count: "{n, plural, one {# day} other {# days}}" } });
  });

  it("a broken translation and a stray key are ignored", () => {
    const m = buildMessages(english, { "a.hello": "Hola {nombre}", "a.extra": "¿?", "c.d": "x" });
    expect(flatten(m)).toEqual(flatten(english));
  });

  it("later layers (approved database rows) win over the file", () => {
    const m = buildMessages(english, { "a.bye": "Adiós" }, { "a.bye": "Chao" });
    expect((m.a as MessageTree).bye).toBe("Chao");
  });

  it("next-intl never shows a raw key: an untranslated text renders in English", () => {
    const messages = buildMessages(english, { "a.bye": "Adiós" });
    // The app's message types describe en.json; these test messages are smaller.
    const t = createTranslator({ locale: "es", messages }) as unknown as
      (key: string, values?: Record<string, string | number>) => string;
    expect(t("a.bye")).toBe("Adiós");
    expect(t("a.hello", { name: "Ana" })).toBe("Hello Ana");
    expect(t("b.count", { n: 2 })).toBe("2 days");
  });

  it("flatten and unflatten are each other's opposite", () => {
    expect(unflatten(flatten(english))).toEqual(english);
  });
});

describe("loadMessages: file plus approved rows, cached", () => {
  beforeEach(() => {
    clearMessagesCache();
    dbReads = 0;
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
  });

  it("English is the file as is, with no database read", async () => {
    expect(await loadMessages("en")).toBe(en);
    expect(dbReads).toBe(0);
  });

  it("Spanish: approved rows over the file over English, read once a minute", async () => {
    dbAnswer = { data: [{ key: "meta.title", text: "Portal (aprobado)" }, { key: "nope.key", text: "x" }], error: null };
    const first = flatten(await loadMessages("es"));
    expect(first["meta.title"]).toBe("Portal (aprobado)");
    expect(first["nope.key"]).toBeUndefined();
    // Every English key is there.
    expect(Object.keys(first).sort()).toEqual(Object.keys(EN).sort());
    await loadMessages("es");
    expect(dbReads).toBe(1);
    clearMessagesCache();
    await loadMessages("es");
    expect(dbReads).toBe(2);
  });

  it("a database error falls back to the file (and English)", async () => {
    dbAnswer = { data: null, error: { code: "boom" } };
    const m = flatten(await loadMessages("es"));
    expect(m["meta.title"]).toBe(ES["meta.title"] ?? EN["meta.title"]);
  });
});

describe("out-of-date detection", () => {
  const english = { "x.a": "Save", "x.b": "Delete", "x.c": "Cancel", "y.d": "Hello {name}" };
  const row = (key: string, text: string, src: string, status: UiRow["status"]): UiRow => ({
    key, text, source_text: src, source_hash: sourceHash(src), status, ai_drafted: false, updated_at: "2026-12-13",
  });

  it("missing, done from the file, outdated file text, approved row, outdated approved row, drafts", () => {
    const file = { "x.a": "Guardar", "x.b": "Eliminar" };
    // x.a was written from the current English; x.b from an older one.
    const sources = { "x.a": sourceHash("Save"), "x.b": sourceHash("Remove") };
    const rows = [
      row("x.c", "Cancelar", "Cancel", "approved"),
      row("y.d", "Hola {name}", "Hi {name}", "approved"),
      row("x.a", "Guardar ya", "Save", "draft"),
    ];
    const items = Object.fromEntries(uiStatus(english, file, sources, rows).map((i) => [i.key, i]));
    expect(items["x.a"]).toMatchObject({ state: "done", from: "file", live: "Guardar", draftOutdated: false });
    expect(items["x.a"].draft?.text).toBe("Guardar ya");
    expect(items["x.b"]).toMatchObject({ state: "outdated", from: "file" });
    expect(items["x.c"]).toMatchObject({ state: "done", from: "database", live: "Cancelar" });
    expect(items["y.d"]).toMatchObject({ state: "outdated", from: "database" });
    expect(countByNamespace(Object.values(items))).toEqual([
      { namespace: "x", total: 3, missing: 0, outdated: 1, review: 1 },
      { namespace: "y", total: 1, missing: 0, outdated: 1, review: 0 },
    ]);
  });

  it("a text with no translation, or only a broken one, is missing", () => {
    const items = uiStatus({ "x.a": "Hi {name}" }, { "x.a": "Hola" }, {}, []);
    expect(items[0]).toMatchObject({ state: "missing", live: null });
  });

  it("a draft made from older English is flagged", () => {
    const items = uiStatus({ "x.a": "Save now" }, {}, {}, [row("x.a", "Guardar", "Save", "draft")]);
    expect(items[0]).toMatchObject({ state: "missing", draftOutdated: true });
  });

  it("help pages: missing, waiting for review, out of date, done", () => {
    const page = (slug: string, language: string, extra: Partial<HelpRow> = {}): HelpRow => ({
      id: `${slug}-${language}`, slug, language, audience: "client", title: `T ${slug}`, body: `B ${slug}`,
      published: true, source_hash: null, ...extra,
    });
    const rows = [
      page("a", "en"), page("b", "en"), page("c", "en"), page("d", "en"),
      page("b", "es", { published: false }),
      page("c", "es", { source_hash: helpSourceHash({ title: "T c", body: "old text" }) }),
      page("d", "es", { source_hash: helpSourceHash({ title: "T d", body: "B d" }) }),
    ];
    expect(helpStatus(rows, "es").map((i) => [i.english.slug, i.state])).toEqual([
      ["a", "missing"], ["b", "review"], ["c", "outdated"], ["d", "done"],
    ]);
  });
});

describe("AI drafts", () => {
  const answer = (text: string): RunAiJobResult => ({
    ok: true, text, conversationId: "c1", modelId: "haiku", modelName: "Haiku 5.5", isBackup: false, isSaver: false,
    tokens: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, costMicroUsd: 1, firstReplyMs: 1,
  });
  const fakeDeps = (replies: RunAiJobResult[]) => {
    const calls: { job: string; instructions: string; content: string }[] = [];
    const audits: string[] = [];
    const deps: TranslateDeps = {
      runAi: async (input) => {
        calls.push({ job: input.job, instructions: input.instructions, content: String(input.messages[0].content) });
        return replies.shift() ?? answer("{}");
      },
      loadInstructions: async () => "Translate well.",
      auditPriceFail: async (key) => { audits.push(key); },
    };
    return { deps, calls, audits };
  };
  const items = [
    { key: "a", english: "Hello {name}" },
    { key: "b", english: "Pay {amount} now" },
    { key: "c", english: "Thanks" },
  ];

  it("runs the 'translation' job with the instructions, the language and the answer format", async () => {
    const { deps, calls } = fakeDeps([answer('{"a":"Hola {name}","b":"Paga {amount} ya","c":"Gracias"}')]);
    const result = await translateItems(deps, "es", items);
    expect(result).toEqual({
      drafts: [{ key: "a", text: "Hola {name}" }, { key: "b", text: "Paga {amount} ya" }, { key: "c", text: "Gracias" }],
      rejected: [],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].job).toBe("translation");
    expect(calls[0].instructions).toContain("Translate well.");
    expect(calls[0].instructions).toContain("Spanish");
    expect(JSON.parse(calls[0].content)).toEqual({ a: "Hello {name}", b: "Pay {amount} now", c: "Thanks" });
  });

  it("asks once more for broken or missing texts, then leaves out what still fails", async () => {
    const { deps, calls } = fakeDeps([
      answer('```json\n{"a":"Hola {nombre}","c":"Gracias"}\n```'),   // a broken, b missing
      answer('{"a":"Hola {name}"}'),                                 // a fixed, b still missing
    ]);
    const result = await translateItems(deps, "es", items);
    expect(result.drafts).toEqual([{ key: "c", text: "Gracias" }, { key: "a", text: "Hola {name}" }]);
    expect(result.rejected).toEqual([{ key: "b", reason: "missing" }]);
    expect(JSON.parse(calls[1].content)).toEqual({ a: "Hello {name}", b: "Pay {amount} now" });
  });

  it("the price guard: an invented dollar amount is refused twice, then audited and left out", async () => {
    const { deps, audits } = fakeDeps([
      answer('{"a":"Hola {name}","b":"Paga {amount} ya","c":"Gracias, son $500"}'),
      answer('{"c":"Gracias ($500)"}'),
    ]);
    const result = await translateItems(deps, "es", items);
    expect(result.rejected).toEqual([{ key: "c", reason: "price" }]);
    expect(audits).toEqual(["c"]);
    // An amount that is in the English may stay.
    const ok = await translateItems(fakeDeps([answer('{"x":"Cuesta $1,500"}')]).deps, "es", [{ key: "x", english: "It costs $1,500" }]);
    expect(ok.drafts).toEqual([{ key: "x", text: "Cuesta $1,500" }]);
  });

  it("help pages are Markdown: only the price check applies", async () => {
    const { deps } = fakeDeps([answer('{"body":"Usa {llaves} libremente"}')]);
    const result = await translateItems(deps, "es", [{ key: "body", english: "Use braces freely" }], { plainText: true });
    expect(result.drafts).toEqual([{ key: "body", text: "Usa {llaves} libremente" }]);
  });

  it("when the AI is paused nothing is drafted", async () => {
    const { deps } = fakeDeps([{ paused: true, reason: "cap" }]);
    expect(await translateItems(deps, "es", items)).toEqual({ drafts: [], rejected: [], paused: "cap" });
  });

  it("reads answers with words around them and refuses non-objects", () => {
    expect(parseAnswer('Here you go: {"a":"b","n":1}')).toEqual({ a: "b" });
    expect(parseAnswer("[1,2]")).toBeNull();
    expect(parseAnswer("no json")).toBeNull();
    expect(buildInstructions(null, "es")).toContain("ONE JSON object");
  });
});

describe("messages/es.json", () => {
  it("has no key that English does not have", () => {
    expect(Object.keys(ES).filter((k) => !(k in EN))).toEqual([]);
  });

  it("every text in it keeps the English placeholders (none is silently dropped)", () => {
    const broken = Object.entries(ES).filter(([k, v]) => !checkTranslation(EN[k], v).ok).map(([k]) => k);
    expect(broken).toEqual([]);
  });

  it("the source hashes cover the file's keys only", () => {
    expect(Object.keys(esSources).filter((k) => !(k in ES))).toEqual([]);
  });

  it("translates at least the main client areas", () => {
    for (const ns of ["meta", "client", "approvals", "messages", "files", "billing", "agreements", "help", "toolkit",
      "referrals", "results", "alerts", "notifications"]) {
      expect(Object.keys(ES).some((k) => k.startsWith(`${ns}.`)), ns).toBe(true);
    }
  });
});
