// Did the signed-in person agree to the AI notice (src/lib/ai-notice/text.ts)?
// Asked on the server each time, so a changed page in the browser can't skip it.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { NOTICE_DATE } from "./text";

// True when they agreed to today's wording. Row-level security returns only
// their own row. Any problem reading it counts as "not yet".
export async function agreedToAiNotice(): Promise<boolean> {
  const { supabase, claims } = await getAuth();
  if (typeof claims?.sub !== "string") return false;
  const { data } = await supabase.from("ai_notice_agreements").select("version").eq("user_id", claims.sub).maybeSingle();
  return (data as { version: string } | null)?.version.startsWith(NOTICE_DATE) ?? false;
}
