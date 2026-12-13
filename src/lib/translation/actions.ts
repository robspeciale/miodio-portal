"use server";
// Server actions for Team > Content > Translations (content.manage only:
// admins and superadmins, after two-factor).
//
// How every action works (the same pattern as the help editor):
//   1. Check the person may manage content, and read and check the form.
//   2. Write through the person's own session, so the database's rules
//      decide again; each change is recorded by the audit trigger.
//   3. Go back to the page with a short message key (?ok=... / ?error=...).
//
// Screen texts:
//   saveUiText      saves a translation as a draft, approves it, or throws
//                   a draft away. The form carries the hash of the English
//                   the person saw: if the English changed meanwhile, the
//                   save is refused so nobody approves against old English.
//                   The text must keep the English placeholders and pass
//                   the price guard.
//   draftUiWithAi   asks the AI to draft up to BATCH missing or out-of-date
//                   texts of one namespace; the good ones are saved as
//                   drafts (never approved).
// Help pages:
//   draftHelpWithAi asks the AI to translate one English page into a draft
//                   page (same slug, unpublished). If a published
//                   translation exists, it goes back to draft until
//                   approved (readers see the English page meanwhile).
//   approveHelp     publishes a translated page and records the hash of the
//                   English it was checked against.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { runAiJob } from "@/lib/ai/run";
import { checkPrices } from "@/lib/ai/price-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { clearMessagesCache } from "@/i18n/messages";
import { isTranslatedLocale, type TranslatedLocale } from "@/i18n/locales";
import { checkTranslation } from "./icu";
import { sourceHash } from "./tree";
import { helpSourceHash } from "./status";
import { translateItems, type TranslateDeps } from "./ai";
import { ENGLISH, loadHelpRows, uiItems } from "./queries";
import { errorFor, type ErrorKey, type OkKey } from "./notices";

const PAGE = "/team/content/translations";
// The most texts one AI request drafts (one click).
const BATCH = 50;
const HASH = /^[0-9a-f]{64}$/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,80}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Goes back to the page (same language and namespace) with a message.
function back(locale: string, place: { ns?: string; tab?: "help" }, notice: {
  ok?: OkKey; error?: ErrorKey; drafted?: number; rejected?: number;
} = {}): never {
  const q = new URLSearchParams({ lang: locale });
  if (place.ns) q.set("ns", place.ns);
  if (place.tab) q.set("tab", place.tab);
  if (notice.ok) q.set("ok", notice.ok);
  if (notice.error) q.set("error", notice.error);
  if (notice.drafted !== undefined) q.set("n", String(notice.drafted));
  if (notice.rejected !== undefined) q.set("r", String(notice.rejected));
  redirect(`${PAGE}?${q}`);
}

// The language from the form; anything else stops the action.
function localeOf(form: FormData): TranslatedLocale {
  const locale = text(form, "lang");
  if (!isTranslatedLocale(locale)) redirect(PAGE);
  return locale;
}

// The real outside world for the AI drafts.
function realDeps(): TranslateDeps {
  return {
    runAi: (input) => runAiJob(input),
    async loadInstructions() {
      const { data } = await createAdminClient().from("ai_prompts").select("body").eq("key", "translation.instructions")
        .order("version", { ascending: false }).limit(1).maybeSingle();
      return (data?.body as string | undefined) ?? null;
    },
    async auditPriceFail(key) {
      // Only the text's key is recorded, never the AI's words.
      await createAdminClient().rpc("log_audit_event", {
        p_action: "translation.price_guard", p_org: null, p_target_table: "ui_translations", p_target_id: null,
        p_summary: "AI translation stated a price the English did not; left out of the draft", p_details: { key },
      });
    },
  };
}

// ---------------------------------------------------------------------
// Screen texts
// ---------------------------------------------------------------------

export async function saveUiText(form: FormData) {
  const locale = localeOf(form);
  const key = text(form, "key");
  const ns = key.split(".")[0];
  const place = { ns };
  if (!(await can("content.manage"))) back(locale, place, { error: "notAllowed" });
  const intent = text(form, "intent");
  const hash = text(form, "hash");
  const english = ENGLISH[key];
  if (english === undefined || !HASH.test(hash) || !["draft", "approve", "discard"].includes(intent)) {
    back(locale, place, { error: "invalid" });
  }
  const { supabase } = await getAuth();

  if (intent === "discard") {
    // Only a draft is thrown away; an approved text stays.
    const { error } = await supabase.from("ui_translations").delete()
      .eq("language", locale).eq("key", key).eq("status", "draft");
    if (error) back(locale, place, { error: errorFor(error) });
    back(locale, place, { ok: "discarded" });
  }

  // The English must still be the one the person translated from.
  if (sourceHash(english) !== hash) back(locale, place, { error: "englishChanged" });
  // The textarea keeps the person's line breaks; only the ends are trimmed.
  const translated = String(form.get("text") ?? "").replace(/\r\n?/g, "\n").trim();
  if (!translated || translated.length > 5000) back(locale, place, { error: "invalid" });
  if (!checkTranslation(english, translated).ok) back(locale, place, { error: "placeholders" });
  if (!checkPrices(translated, [], english).ok) back(locale, place, { error: "price" });

  const status = intent === "approve" ? "approved" : "draft";
  const values = { text: translated, source_text: english, source_hash: hash, status };
  // Update the row if there is one, else add it. (An "upsert" would also
  // try to write language and key on update, which the database forbids.)
  const { data: existing, error: readError } = await supabase.from("ui_translations").select("id")
    .eq("language", locale).eq("key", key).maybeSingle();
  if (readError) back(locale, place, { error: errorFor(readError) });
  const { error } = existing
    ? await supabase.from("ui_translations").update(values).eq("id", existing.id as string)
    : await supabase.from("ui_translations").insert({ language: locale, key, ...values });
  if (error) back(locale, place, { error: errorFor(error) });
  if (status === "approved") clearMessagesCache();
  back(locale, place, { ok: status === "approved" ? "approved" : "saved" });
}

export async function draftUiWithAi(form: FormData) {
  const locale = localeOf(form);
  const ns = text(form, "ns");
  if (!NAMESPACE.test(ns)) back(locale, {}, { error: "invalid" });
  const place = { ns };
  if (!(await can("content.manage"))) back(locale, place, { error: "notAllowed" });

  // What needs a draft: missing or out of date, with no up-to-date draft yet.
  const todo = (await uiItems(locale))
    .filter((i) => i.namespace === ns && i.state !== "done" && !(i.draft && !i.draftOutdated))
    .slice(0, BATCH);
  if (todo.length === 0) back(locale, place, { error: "nothingToDraft" });

  const result = await translateItems(realDeps(), locale, todo.map((i) => ({ key: i.key, english: i.english })));
  if (result.paused) back(locale, place, { error: "paused" });

  const { supabase } = await getAuth();
  const byKey = new Map(todo.map((i) => [i.key, i]));
  let saved = 0;
  for (const draft of result.drafts) {
    const item = byKey.get(draft.key)!;
    const values = { text: draft.text, source_text: item.english, source_hash: item.hash, status: "draft", ai_drafted: true };
    // An approved row (out of date) goes back to draft with the new text;
    // the file's text or English shows until a person approves.
    const { data: existing } = await supabase.from("ui_translations").select("id")
      .eq("language", locale).eq("key", draft.key).maybeSingle();
    const { error } = existing
      ? await supabase.from("ui_translations").update(values).eq("id", existing.id as string)
      : await supabase.from("ui_translations").insert({ language: locale, key: draft.key, ...values });
    if (error) back(locale, place, { error: errorFor(error), drafted: saved, rejected: result.rejected.length });
    saved++;
  }
  clearMessagesCache();
  back(locale, place, { ok: "drafted", drafted: saved, rejected: result.rejected.length });
}

// ---------------------------------------------------------------------
// Help pages
// ---------------------------------------------------------------------

export async function draftHelpWithAi(form: FormData) {
  const locale = localeOf(form);
  const slug = text(form, "slug");
  const place = { tab: "help" as const };
  if (!SLUG.test(slug) || slug.length > 80) back(locale, place, { error: "invalid" });
  if (!(await can("content.manage"))) back(locale, place, { error: "notAllowed" });

  const rows = await loadHelpRows(locale);
  const english = rows.find((r) => r.language === "en" && r.slug === slug);
  if (!english) back(locale, place, { error: "invalid" });
  const current = rows.find((r) => r.language === locale && r.slug === slug) ?? null;

  // Title and text are translated together, as two items of one request.
  const result = await translateItems(realDeps(), locale, [
    { key: "title", english: english.title },
    { key: "body", english: english.body },
  ], { plainText: true });
  if (result.paused) back(locale, place, { error: "paused" });
  const out = Object.fromEntries(result.drafts.map((d) => [d.key, d.text]));
  if (!out.title || !out.body) {
    back(locale, place, { error: result.rejected.some((r) => r.reason === "price") ? "price" : "generic" });
  }

  const values = {
    title: out.title.slice(0, 200), body: out.body.slice(0, 50000), audience: english.audience,
    published: false, source_hash: helpSourceHash(english),
  };
  const { supabase } = await getAuth();
  const { error } = current
    ? await supabase.from("help_articles").update(values).eq("id", current.id)
    : await supabase.from("help_articles").insert({ slug, language: locale, starter: false, ...values });
  if (error) back(locale, place, { error: errorFor(error) });
  back(locale, place, { ok: "helpDrafted" });
}

export async function approveHelp(form: FormData) {
  const locale = localeOf(form);
  const id = text(form, "id");
  const hash = text(form, "hash");
  const place = { tab: "help" as const };
  if (!UUID.test(id) || !HASH.test(hash)) back(locale, place, { error: "invalid" });
  if (!(await can("content.manage"))) back(locale, place, { error: "notAllowed" });

  const rows = await loadHelpRows(locale);
  const page = rows.find((r) => r.id === id && r.language === locale);
  const english = page && rows.find((r) => r.language === "en" && r.slug === page.slug);
  if (!page || !english) back(locale, place, { error: "invalid" });
  // The English must still be the one the person checked against.
  if (helpSourceHash(english) !== hash) back(locale, place, { error: "englishChanged" });

  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("help_articles")
    .update({ published: true, source_hash: hash, starter: false }).eq("id", id).select("id");
  if (error) back(locale, place, { error: errorFor(error) });
  if (!data?.length) back(locale, place, { error: "notAllowed" });
  back(locale, place, { ok: "helpApproved" });
}
