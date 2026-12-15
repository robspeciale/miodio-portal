// Data for the standard bot list (Team settings) and the bots on one quote.
// Runs with the signed-in person's own session, so the database's rules
// decide what comes back (staff only, after two-factor).
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/agreements/queries";

export type StandardBot = { id: string; name: string; description: string; active: boolean; position: number };
export type QuoteBot = {
  id: string; standard_bot_id: string | null; name: string; description: string;
  source: "standard" | "custom" | "suggested"; approved: boolean; position: number;
};

// Fails loudly instead of showing an empty list that would look like "none".
function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Bots query failed: ${result.error.message}`);
  return result.data as T;
}

// Every standard bot, in list order. onlyActive: just the ones still offered.
export async function listStandardBots(onlyActive = false): Promise<StandardBot[]> {
  const { supabase } = await getAuth();
  let query = supabase.from("standard_bots").select("id, name, description, active, position");
  if (onlyActive) query = query.eq("active", true);
  return must(await query.order("position").order("name")) as StandardBot[];
}

// The bots on one quote, in the order the client will read them.
export async function listQuoteBots(quoteId: string): Promise<QuoteBot[]> {
  if (!isUuid(quoteId)) return [];
  const { supabase } = await getAuth();
  return must(await supabase.from("quote_bots")
    .select("id, standard_bot_id, name, description, source, approved, position")
    .eq("quote_id", quoteId).order("position").order("created_at")) as QuoteBot[];
}
