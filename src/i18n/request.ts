// Decides which language each request is shown in.
// Every piece of text lives in messages/<language>.json, never in the code,
// so adding a language later is translation work only.
import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";

// Languages we have message files for. English only at launch.
export const locales = ["en"] as const;
export type Locale = (typeof locales)[number];
const fallback: Locale = "en";

export default getRequestConfig(async () => {
  // The user's saved language is kept in a small cookie named "locale".
  const saved = (await cookies()).get("locale")?.value;
  const locale: Locale = locales.includes(saved as Locale) ? (saved as Locale) : fallback;
  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
    // Dates and times are stored in UTC and shown in the user's own time zone later.
    timeZone: "America/New_York",
  };
});
