// Builds the texts a page is shown with, for one language.
//
//   English (messages/en.json)
//     <- the language's file (messages/es.json)
//       <- the team's APPROVED translations in the database (ui_translations)
//
// Why a database layer on top of the file: the team approves translations
// in the portal (Team > Content > Translations), and the live site cannot
// rewrite its own files. So approved rows are read from the database and
// laid over the file at request time. A developer can later copy approved
// rows into messages/es.json (the file is the long-term home); until then
// the database row wins.
//
// Each layer only replaces texts that exist in English and keep their
// placeholders (src/lib/translation/tree.ts). Anything missing or broken
// shows in English.
//
// The approved rows are read with the publishable key (they are public:
// the database lets anyone read approved rows) and kept in memory for one
// minute, so pages do not ask the database on every request. After the team
// approves a text, this server copy is cleared at once; other servers pick
// it up within the minute. If the database cannot be reached, the file's
// texts are used.
import "server-only";
import { createClient } from "@supabase/supabase-js";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { buildMessages, flatten, type FlatMessages, type MessageTree } from "@/lib/translation/tree";
import type { Locale, TranslatedLocale } from "./locales";

const ENGLISH = en as MessageTree;
// Each translated language's file, as flat keys.
export const FILES: Record<TranslatedLocale, FlatMessages> = { es: flatten(es as MessageTree) };

// How long the approved rows (and the texts built from them) are kept.
const CACHE_MS = 60_000;
// The longest a page waits for the database before using the file alone.
const READ_TIMEOUT_MS = 2_000;

type Cached = { at: number; messages: MessageTree };
const cache = new Map<TranslatedLocale, Cached>();

// Forgets the cached texts (called after the team approves or removes a
// translation, so this server shows the change straight away).
export function clearMessagesCache() {
  cache.clear();
}

// The approved database rows for one language, as flat keys. Empty when the
// database is not configured, slow or answers with an error.
async function approvedRows(locale: TranslatedLocale): Promise<FlatMessages> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return {};
  try {
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const read = db.from("ui_translations").select("key, text").eq("language", locale).eq("status", "approved");
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_TIMEOUT_MS));
    const result = await Promise.race([read, timeout]);
    if (!result || result.error || !result.data) return {};
    return Object.fromEntries((result.data as { key: string; text: string }[]).map((r) => [r.key, r.text]));
  } catch {
    return {};
  }
}

// The texts for one language, ready for next-intl.
export async function loadMessages(locale: Locale): Promise<MessageTree> {
  if (locale === "en") return ENGLISH;
  const hit = cache.get(locale);
  const now = Date.now();
  if (hit && now - hit.at < CACHE_MS) return hit.messages;
  const messages = buildMessages(ENGLISH, FILES[locale], await approvedRows(locale));
  cache.set(locale, { at: now, messages });
  return messages;
}
