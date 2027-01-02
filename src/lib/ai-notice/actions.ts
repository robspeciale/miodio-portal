"use server";
// "Start chat" on the AI notice: saves who agreed, to which wording, and when
// (the database takes the person and the time itself), then shows the page
// again, now with the chat open.
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { isNoticeVersion } from "./text";

// Returns false when it could not be saved; the notice then stays.
export async function agreeToAiNotice(version: string): Promise<boolean> {
  if (!isNoticeVersion(version)) return false;
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("agree_to_ai_notice", { p_version: version });
  if (error) return false;
  refresh();
  return true;
}
