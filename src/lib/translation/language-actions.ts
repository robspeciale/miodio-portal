"use server";
// Saves the signed-in person's language (Settings > Language,
// /account/language).
//
// The choice is kept in two places:
//   * user_settings.language in the database, the person's own row (the
//     database lets people write only their own settings), so it follows
//     them to a new device (src/proxy.ts copies it into the cookie there);
//   * the "locale" cookie on this device, which src/i18n/request.ts reads on
//     every page, so the change shows straight away.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { isLocale, LOCALE_COOKIE } from "@/i18n/locales";

const PAGE = "/account/language";

export async function saveLanguage(form: FormData) {
  const { supabase, claims, state } = await getAuth();
  if (!state.signedIn || !claims?.sub) redirect("/sign-in");
  // Viewing as a client: settings are the superadmin's own, so nothing changes.
  if (state.viewingAs) redirect(PAGE);
  const language = String(form.get("language") ?? "");
  if (!isLocale(language)) redirect(`${PAGE}?error=invalid`);

  const { error } = await supabase.from("user_settings").upsert(
    { user_id: claims.sub, language, updated_at: new Date().toISOString() },
    { onConflict: "user_id" },
  );
  if (error) redirect(`${PAGE}?error=saveFailed`);
  (await cookies()).set(LOCALE_COOKIE, language, { path: "/", maxAge: 31_536_000, sameSite: "lax", secure: true });
  redirect(`${PAGE}?saved=1`);
}
