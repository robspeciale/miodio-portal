// The second-step form with this person's own methods filled in. Pages use
// this one; the form itself (./verify-form.tsx) runs in the browser.
import { getTranslations } from "next-intl/server";
import { getAuth } from "@/lib/auth/session";
import { myMethods, type Methods } from "@/lib/auth/two-factor";
import { VerifyForm, type VerifyProps } from "./verify-form";

export async function VerifyStep(props: VerifyProps) {
  const { supabase } = await getAuth();
  const methods = await myMethods(supabase);
  // The list could not be read just now: show the code box, as before.
  const none = methods.apps.length + methods.keys.length === 0;
  return <VerifyForm {...props} methods={none ? { apps: [{ id: "", name: null, created_at: "" }], keys: [] } : methods} />;
}

// The line under the title: what to have ready.
export async function verifySubtitle(fresh = false): Promise<string> {
  const t = await getTranslations("auth.verify2fa");
  const { supabase } = await getAuth();
  const { apps, keys }: Methods = await myMethods(supabase);
  const which = keys.length === 0 ? "app" : apps.length === 0 ? "key" : "either";
  return t(`${fresh ? "fresh" : "subtitle"}.${which}`);
}
