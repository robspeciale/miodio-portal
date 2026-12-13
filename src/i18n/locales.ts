// The languages the portal speaks, as a plain list (no server code here, so
// screens, server code and src/proxy.ts can all use it).
//
// English is the source of every text (messages/en.json). Spanish is the
// first translation (the owner's decision). A new language needs: its code
// here, a messages/<code>.json file (it may start as "{}"), and the same
// code in the database checks of migration 20261213106000_translations.sql.
export const locales = ["en", "es"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "en";

// The languages that are translated from English (everything but English).
export const translatedLocales = locales.filter((l): l is Exclude<Locale, "en"> => l !== "en");
export type TranslatedLocale = (typeof translatedLocales)[number];

// The small cookie that remembers a person's language on this device.
export const LOCALE_COOKIE = "locale";

export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (locales as readonly string[]).includes(v);
export const isTranslatedLocale = (v: unknown): v is TranslatedLocale =>
  typeof v === "string" && (translatedLocales as readonly string[]).includes(v);
