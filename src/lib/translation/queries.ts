// Reading what Team > Content > Translations shows.
//
// The database rows are read with the signed-in person's own session, so the
// rules decide: content.manage (admins, superadmins, after two-factor) sees
// drafts; everyone else would see approved rows only.
import "server-only";
import en from "../../../messages/en.json";
import esSources from "../../i18n/sources/es.json";
import { createClient } from "@/lib/supabase/server";
import { FILES } from "@/i18n/messages";
import type { TranslatedLocale } from "@/i18n/locales";
import { flatten, type FlatMessages, type MessageTree } from "./tree";
import { helpStatus, uiStatus, type HelpRow, type UiRow } from "./status";

// messages/en.json as flat keys: the source of every translation.
export const ENGLISH: FlatMessages = flatten(en as MessageTree);

// Which English each file text was written from (scripts/i18n-sources.ts).
const SOURCES: Record<TranslatedLocale, Record<string, string>> = { es: esSources as Record<string, string> };

export async function loadUiRows(locale: TranslatedLocale): Promise<UiRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("ui_translations")
    .select("key, text, source_text, source_hash, status, ai_drafted, updated_at").eq("language", locale);
  return (data ?? []) as UiRow[];
}

// Every screen text with its state in this language.
export async function uiItems(locale: TranslatedLocale) {
  return uiStatus(ENGLISH, FILES[locale], SOURCES[locale], await loadUiRows(locale));
}

const HELP_COLUMNS = "id, slug, language, audience, title, body, published, source_hash";

// The English help pages and their translations (drafts included).
export async function loadHelpRows(locale: TranslatedLocale): Promise<HelpRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("help_articles").select(HELP_COLUMNS)
    .in("language", ["en", locale]).order("title");
  return (data ?? []) as HelpRow[];
}

export async function helpItems(locale: TranslatedLocale) {
  return helpStatus(await loadHelpRows(locale), locale);
}
