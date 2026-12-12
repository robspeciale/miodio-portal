// Builds the agreement (contract) for an accepted quote: takes the active
// version of the quote's contract template, merges the quote in, and stores
// the frozen text with its SHA-256 fingerprint through the database function
// public.server_create_contract (migration 20261212101000).
//
// Runs with the server's secret key, ONLY after the person's own step
// succeeded under their session (public.accept_quote or
// public.start_online_purchase), which checked that they are the Owner.
// The database function refuses anything but an accepted quote, refuses a
// fingerprint that does not match the text, and never replaces a signed
// contract. Building again for the same quote (for example after a new
// template version) makes a NEW contract and marks the unsigned one void.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildMergeValues, mergeTemplate, sha256Hex, type QuoteForMerge } from "./merge";

export type PreparedContract = { templateId: string; title: string; body: string; sha256: string };

// The pure part (tested on its own): template + quote -> frozen text.
export function prepareContract(
  template: { id: string; title: string; body: string },
  quote: QuoteForMerge,
  clientCompany: string,
  today: Date,
): PreparedContract {
  // A quote with an unpriced line never reaches here (it cannot be approved
  // or accepted), but check anyway: an agreement must never say "$0".
  if (quote.lines.length === 0) throw new Error("A quote without lines has no agreement");
  const body = mergeTemplate(template.body, buildMergeValues(quote, clientCompany, today));
  // The title drops the "(DRAFT ...)" note the team sees on the template.
  const title = template.title.replace(/\s*\(DRAFT[^)]*\)\s*$/, "").trim() || template.title;
  return { templateId: template.id, title, body, sha256: sha256Hex(body) };
}

type LineRow = {
  description: string | null;
  quantity: number;
  unit_price_cents: number | null;
  position: number;
  offers: { name: string } | null;
};

// Loads what the merge needs and stores the contract. Returns its id.
export async function buildContractForQuote(admin: SupabaseClient, quoteId: string, today = new Date()): Promise<string> {
  const { data: quote, error: quoteError } = await admin
    .from("quotes")
    .select("id, org_id, status, title, scope, deposit_percent, contract_template_key, organizations(name), quote_items(description, quantity, unit_price_cents, position, offers(name))")
    .eq("id", quoteId)
    .maybeSingle();
  if (quoteError || !quote) throw new Error(`Quote not found: ${quoteError?.code ?? "none"}`);

  const { data: template, error: templateError } = await admin
    .from("contract_templates")
    .select("id, title, body")
    .eq("key", quote.contract_template_key as string)
    .eq("status", "active")
    .maybeSingle();
  if (templateError || !template) throw new Error(`No active template for ${quote.contract_template_key}`);

  const lines = ((quote.quote_items ?? []) as unknown as LineRow[])
    .sort((a, b) => a.position - b.position)
    .map((l) => {
      if (l.unit_price_cents === null) throw new Error("A quote line has no price");
      return { name: l.offers?.name ?? "Service", description: l.description, quantity: l.quantity, unitPriceCents: l.unit_price_cents };
    });
  const org = quote.organizations as unknown as { name: string } | null;
  const prepared = prepareContract(
    template as { id: string; title: string; body: string },
    { id: quote.id as string, title: quote.title as string, scope: quote.scope as string | null, depositPercent: quote.deposit_percent as number, lines },
    org?.name ?? "Client",
    today,
  );

  const { data: contractId, error } = await admin.rpc("server_create_contract", {
    p_quote: quoteId,
    p_template: prepared.templateId,
    p_title: prepared.title,
    p_body: prepared.body,
    p_sha256: prepared.sha256,
  });
  if (error || typeof contractId !== "string") throw new Error(`Contract not stored: ${error?.code ?? "no id"}`);
  return contractId;
}
