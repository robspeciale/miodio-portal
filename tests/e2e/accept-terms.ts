// For browser tests that make a client account directly: ticks the Terms box
// for it, the way the real page does, so signing in opens the portal at once.
// (Team accounts are never asked; ticking it for them changes nothing.)
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/terms/rules";

// admin: a Supabase client with the secret key.
type Admin = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: unknown }> };

export async function acceptTerms(admin: unknown, userId: string) {
  const { error } = await (admin as Admin).rpc("terms_accept", {
    p_user: userId, p_email: null, p_terms_version: TERMS_VERSION, p_privacy_version: PRIVACY_VERSION,
    p_checkbox_text: "Ticked by a browser test", p_ip: null, p_user_agent: null,
  });
  if (error) throw error;
}
