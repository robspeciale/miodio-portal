// Decides which language each request is shown in, and with which texts.
// Every piece of text lives in messages/<language>.json, never in the code,
// so adding a language later is translation work only.
//
// The language: the "locale" cookie (set from the person's account settings,
// /account/language, and copied from their saved choice on a new device by
// src/proxy.ts). English when there is none.
//
// The texts (src/i18n/messages.ts): English, with the language's file laid
// over it, and the team's approved translations from the database over that.
// A text missing in a translation shows in English.
import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { defaultLocale, isLocale, LOCALE_COOKIE } from "./locales";
import { loadMessages } from "./messages";

// Kept here too, because earlier code imports the list from this file.
export { locales, type Locale } from "./locales";

export default getRequestConfig(async () => {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale = isLocale(saved) ? saved : defaultLocale;
  return {
    locale,
    messages: await loadMessages(locale),
    // Dates and times are stored in UTC and shown in the user's own time zone later.
    timeZone: "America/New_York",
  };
});
