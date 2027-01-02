// Data for the quote and agreement screens, for clients and for the team.
//
// Every query runs with the signed-in person's own session, so the
// database's row-level security decides what comes back: a client only
// gets their own company's quotes once sent, and their own agreements; the
// team gets the companies they reach, after two-factor. A failed query
// throws instead of showing an empty list that would look like "none".
import "server-only";
import { currentPriceCents } from "@/lib/billing/founding";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";

// Ids look like 8-4-4-4-12 hex digits; anything else cannot be a row.
export const isUuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Agreements query failed: ${result.error.message}`);
  return result.data as T;
}

export type QuoteStatus = "ai_draft" | "draft" | "approved" | "sent" | "accepted" | "declined" | "expired" | "void";
export type ContractStatus = "awaiting_signature" | "signed" | "void";

export type QuoteLine = {
  id: string;
  offer_id: string;
  pricing: "listed" | "quoted";
  description: string | null;
  quantity: number;
  unit_price_cents: number | null;
  position: number;
  // A package: the price of each part. They add up to unit_price_cents.
  price_items: { name: string; cents: number }[] | null;
  offers: { name: string; key: string; list_price_cents?: number | null; founding_price_cents?: number | null } | null;
};

export type Quote = {
  id: string;
  org_id: string;
  status: QuoteStatus;
  source: "staff" | "ai" | "buy_online";
  title: string;
  scope: string | null;
  total_cents: number;
  deposit_percent: number;
  contract_template_key: string;
  valid_until: string | null;
  approved_at: string | null;
  sent_at: string | null;
  accepted_at: string | null;
  created_at: string;
  // Proposal details (the one-link sign-and-pay page).
  proposal_number: number;
  purpose: string | null;
  deliverables: string | null;
  not_included: string | null;
  // Online orders only: the words next to each box, when MioDio signs, and
  // when MioDio cancelled and refunded it.
  confirmations: string[] | null;
  sign_note: string | null;
  cancelled_at: string | null;
  timeline: string | null;
  signer_name: string | null;
  signer_email: string | null;
  signer_title: string | null;
  client_legal_name: string | null;
  client_address: string | null;
  client_entity: string | null; // e.g. "a Florida limited liability company" (an NDA blank)
  allow_pay_in_full: boolean;
  is_test: boolean;
  countersignature_id: string | null; // MioDio's signature stamped at issue (null: SAMPLE, test only)
  countersigned_at: string | null;
  organizations?: { name: string } | null;
  quote_items?: QuoteLine[];
};

export type ContractSummary = {
  id: string;
  quote_id: string;
  title: string;
  status: ContractStatus;
  signed_at: string | null;
  signed_pdf_file_id: string | null;
  created_at: string;
};

export type SignatureEvent = {
  id: string;
  event: "sent" | "viewed" | "consented" | "signed" | "downloaded";
  at: string;
  actor_email: string | null;
  ip: string | null;
  ip_source: string | null;
};

export const QUOTE_COLUMNS =
  "id, org_id, status, source, title, scope, total_cents, deposit_percent, contract_template_key, valid_until, " +
  "approved_at, sent_at, accepted_at, created_at, proposal_number, purpose, deliverables, not_included, confirmations, sign_note, cancelled_at, timeline, signer_name, " +
  "signer_email, signer_title, client_legal_name, client_address, client_entity, allow_pay_in_full, is_test, countersignature_id, countersigned_at";
export const LINE_COLUMNS = "id, offer_id, pricing, description, quantity, unit_price_cents, position, price_items, offers(name, key, list_price_cents, founding_price_cents)";
const CONTRACT_COLUMNS = "id, quote_id, title, status, signed_at, signed_pdf_file_id, created_at";

const sortLines = (q: Quote): Quote => ({ ...q, quote_items: [...(q.quote_items ?? [])].sort((a, b) => a.position - b.position) });

// ---------------------------------------------------------------------------
// Client side
// ---------------------------------------------------------------------------

// The company's quotes (only sent ones come back for clients) and their
// agreements, newest first.
export const listClientAgreements = cache(async (orgId: string) => {
  const { supabase } = await getAuth();
  const [quotes, contracts] = await Promise.all([
    supabase.from("quotes").select(QUOTE_COLUMNS).eq("org_id", orgId).order("created_at", { ascending: false }),
    supabase.from("contracts").select(CONTRACT_COLUMNS).eq("org_id", orgId).neq("status", "void")
      .order("created_at", { ascending: false }),
  ]);
  return { quotes: must(quotes) as unknown as Quote[], contracts: must(contracts) as unknown as ContractSummary[] };
});

// One quote with its lines and its live agreement (if any). Null when it
// does not exist OR the person may not see it (the same answer).
export const getQuote = cache(async (id: string) => {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  const quote = must(await supabase.from("quotes")
    .select(`${QUOTE_COLUMNS}, organizations(name), quote_items(${LINE_COLUMNS})`).eq("id", id).maybeSingle()) as unknown as Quote | null;
  if (!quote) return null;
  const contracts = must(await supabase.from("contracts").select(CONTRACT_COLUMNS).eq("quote_id", id)
    .order("created_at", { ascending: false })) as unknown as ContractSummary[];
  return { quote: sortLines(quote), contracts };
});

// One agreement with its full text, its signing trail and its signature.
export const getContract = cache(async (id: string) => {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  const contract = must(await supabase.from("contracts")
    .select(`${CONTRACT_COLUMNS}, org_id, body, sha256, template_key, template_version, superseded_by, organizations(name)`)
    .eq("id", id).maybeSingle()) as unknown as
    (ContractSummary & { org_id: string; body: string; sha256: string; template_key: string; template_version: number;
      superseded_by: string | null; organizations: { name: string } | null }) | null;
  if (!contract) return null;
  const [events, signatures] = await Promise.all([
    supabase.from("signature_events").select("id, event, at, actor_email, ip, ip_source").eq("contract_id", id).order("at"),
    supabase.from("signatures").select("id, typed_name, method, signed_at, consent_version").eq("contract_id", id),
  ]);
  return {
    contract,
    events: must(events) as SignatureEvent[],
    signatures: must(signatures) as { id: string; typed_name: string; method: string; signed_at: string; consent_version: string }[],
  };
});

// The offers a company may buy online (MioDio Command Center Starter and
// Full), at the price in force. Read from the public catalog.
export const listBuyOnlineOffers = cache(async () => {
  const { supabase } = await getAuth();
  const rows = must(await supabase.from("offers")
    .select("key, name, description, list_price_cents, founding_price_cents, deposit_percent, contract_template_key")
    .eq("buy_online", true).eq("active", true).not("contract_template_key", "is", null).order("sort_order")) as
    { key: string; name: string; description: string | null; list_price_cents: number; founding_price_cents: number | null;
      deposit_percent: number; contract_template_key: string }[];
  return rows.map((o) => ({ ...o, price_cents: currentPriceCents(o)! }));
});

// ---------------------------------------------------------------------------
// Team side
// ---------------------------------------------------------------------------

// Quotes of every company this team member reaches, newest first.
export async function listTeamQuotes() {
  const { supabase } = await getAuth();
  return must(await supabase.from("quotes").select(`${QUOTE_COLUMNS}, organizations(name)`)
    .order("created_at", { ascending: false }).limit(300)) as unknown as Quote[];
}

// Companies this team member reaches (for "New quote").
export async function listQuoteOrgs() {
  const { supabase } = await getAuth();
  return must(await supabase.from("organizations").select("id, name, status").neq("status", "past").order("name")) as
    { id: string; name: string; status: string }[];
}

// The active offer catalog, for adding lines.
export async function listCatalog() {
  const { supabase } = await getAuth();
  return must(await supabase.from("offers").select("id, key, name, pricing, list_price_cents, founding_price_cents")
    .eq("active", true).order("sort_order")) as
    { id: string; key: string; name: string; pricing: "listed" | "quoted"; list_price_cents: number | null; founding_price_cents: number | null }[];
}

// Contract templates, newest version first within each key.
export async function listTemplates() {
  const { supabase } = await getAuth();
  return must(await supabase.from("contract_templates").select("id, key, version, title, status, created_at, activated_at")
    .order("key").order("version", { ascending: false })) as
    { id: string; key: string; version: number; title: string; status: "draft" | "active" | "retired"; created_at: string; activated_at: string | null }[];
}

export async function getTemplate(id: string) {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  return must(await supabase.from("contract_templates").select("id, key, version, title, body, status, created_at, activated_at")
    .eq("id", id).maybeSingle()) as
    { id: string; key: string; version: number; title: string; body: string; status: "draft" | "active" | "retired"; created_at: string; activated_at: string | null } | null;
}

// The keys of agreements that have an active version (for a quote's
// "Agreement" choice).
export async function listActiveTemplateKeys() {
  const { supabase } = await getAuth();
  const rows = must(await supabase.from("contract_templates").select("key, title").eq("status", "active").order("key")) as
    { key: string; title: string }[];
  return rows;
}
