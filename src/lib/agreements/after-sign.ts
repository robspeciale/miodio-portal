// What happens after the Owner signs an agreement (Build spec flow 5, steps
// 7 and 8; flow 2 part B, steps 3 and 5):
//   1. make the signed PDF (text, signature, signing record), store it in
//      the "org-files" bucket and record it on the contract and in files;
//   2. email it to both sides: the signer, and MioDio's own copy;
//   3. ask billing for the deposit invoice (createDepositInvoice). When no
//      invoice comes back, the signed agreement "stays on the deal": a note
//      goes on the company's open deal so the team follows up.
//
// Each step stands on its own: a failure is logged (as a short code, never
// content) and the next step still runs. Running it again is safe: a PDF
// that exists is not made or emailed again, and the billing function is
// expected to be safe to call twice for one quote.
//
// The outside world comes in through `deps`, so the tests can pass pretend
// versions (tests/agreements-after-sign.test.ts). The real ones, using the
// server's secret key, come from realAfterSignDeps() below.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail, type Email, type SendResult } from "@/lib/email/resend";
import { CONTACT_EMAIL } from "@/lib/email/templates/layout";
import { createDepositInvoice, type DepositInput, type DepositLine } from "@/lib/billing/deposit";
import { buildSignedPdfDocument, type PdfEvent, type PdfInput } from "./pdf";
import { COUNTERSIGNER, TERMS_VERSION, dayInNewYork, longDate } from "./proposal-docs";
import { proposalLabel } from "./proposal-link";
import { getSealer, sealPdf, type SealKeyRow, type SealKeyStore } from "./seal/service";
import { sha256Hex } from "./merge";
import { signedAgreementEmail } from "./email";
import { adminLinkReader, openProposalLink } from "./proposal-issue";

// Everything the steps need about one signed agreement.
export type SignedBundle = {
  contractId: string;
  orgId: string;
  quoteId: string;
  title: string;
  body: string;
  sha256: string;
  clientCompany: string;
  hasPdf: boolean;
  // "proposal": signed on a one-link proposal page (/o/<code>). Its PDF
  // carries MioDio's countersignature and is sealed; payment happens on the
  // link page itself, so no deposit invoice is made here.
  kind: "portal" | "proposal";
  countersign?: PdfInput["countersign"];
  // A proposal's cover and Acceptance page facts.
  proposal?: PdfInput["proposal"];
  depositPercent: number;
  lines: DepositLine[];
  signature: {
    typedName: string;
    method: "typed" | "drawn" | "uploaded";
    drawnPng: string | null;
    signedAt: string;
    email: string | null;
    consentVersion: string;
  };
  events: PdfEvent[];
};

export type AfterSignDeps = {
  load: (contractId: string) => Promise<SignedBundle | null>;
  // Stores the bytes and records them on the contract.
  savePdf: (bundle: SignedBundle, bytes: Uint8Array, fileName: string, seal?: SealFacts) => Promise<void>;
  // Seals a proposal's PDF (src/lib/agreements/seal). Missing = not sealed.
  sealCertificate?: () => Promise<string>;
  seal?: (doc: Awaited<ReturnType<typeof buildSignedPdfDocument>>) => Promise<{ bytes: Uint8Array } & SealFacts>;
  // Where the Verify page is, printed on the signing record of sealed files.
  verifyUrl?: string;
  // One-link proposals: the proposal's own link, put in the signer's copy
  // (where they pay the deposit and balance). Null when it can't be opened.
  proposalLink?: (quoteId: string) => Promise<string | null>;
  sendEmail: (email: Email) => Promise<SendResult>;
  createDepositInvoice: (input: DepositInput) => Promise<{ invoiceId: string } | null>;
  // A note on the company's open deal, for the team.
  noteOnDeal: (orgId: string, text: string) => Promise<void>;
  // A short entry in the audit log (codes only, no content).
  log: (action: string, orgId: string, contractId: string, summary: string, details?: Record<string, unknown>) => Promise<void>;
};

// What a sealed PDF carries, stored in public.contract_seals.
export type SealFacts = { certSha256: string; timestamp: { at: string; authority: string } | null };

export type AfterSignResult = {
  pdf: "made" | "exists" | "failed";
  emails: number;   // how many emails went out
  deposit: "created" | "pending" | "failed";
};

// A short error code for the log: never a message that could hold content.
const code = (e: unknown) => (e instanceof Error ? e.name : "error");

export async function afterContractSigned(contractId: string, deps: AfterSignDeps): Promise<AfterSignResult | null> {
  const bundle = await deps.load(contractId);
  if (!bundle) return null;
  const result: AfterSignResult = { pdf: bundle.hasPdf ? "exists" : "failed", emails: 0, deposit: "failed" };

  // 1 and 2. The PDF, then the emails (only when the PDF is made now).
  if (!bundle.hasPdf) {
    try {
      const sealing = bundle.kind === "proposal" && deps.seal ? deps.seal : null;
      // The seal's certificate is printed on the record, so it is known
      // before the PDF is made: seal() reads it from its own identity.
      const certSha256 = sealing ? await deps.sealCertificate?.() : undefined;
      const doc = await buildSignedPdfDocument({
        contractId: bundle.contractId, title: bundle.title, body: bundle.body, sha256: bundle.sha256,
        clientCompany: bundle.clientCompany, signature: bundle.signature, events: bundle.events,
        countersign: bundle.countersign, proposal: bundle.proposal,
        seal: certSha256 && deps.verifyUrl ? { certSha256, verifyUrl: deps.verifyUrl } : undefined,
      });
      const fileName = signedFileName(bundle.title, bundle.contractId);
      let bytes: Uint8Array;
      if (sealing) {
        const sealed = await sealing(doc);
        bytes = sealed.bytes;
        await deps.savePdf(bundle, bytes, fileName, { certSha256: sealed.certSha256, timestamp: sealed.timestamp });
        if (!sealed.timestamp) {
          // Sealed, but no time-stamping service answered: the team should know.
          await deps.log("contracts.timestamp_missing", bundle.orgId, contractId, "Sealed without an outside timestamp");
        }
      } else {
        bytes = await doc.save();
        await deps.savePdf(bundle, bytes, fileName);
      }
      result.pdf = "made";

      const pdfBase64 = Buffer.from(bytes).toString("base64");
      // Both sides: the signer and MioDio's copy (each once).
      const recipients = [...new Set([bundle.signature.email, CONTACT_EMAIL].filter((e): e is string => !!e))];
      const link = bundle.kind === "proposal" && deps.proposalLink && bundle.quoteId
        ? await deps.proposalLink(bundle.quoteId).catch(() => null) : null;
      for (const to of recipients) {
        const sent = await deps.sendEmail(signedAgreementEmail({
          to, title: bundle.title, clientCompany: bundle.clientCompany, contractId: bundle.contractId, pdfBase64, fileName,
          verifyUrl: bundle.kind === "proposal" ? deps.verifyUrl : undefined,
          // Only the signer's copy carries their private link.
          proposalUrl: to === bundle.signature.email ? link ?? undefined : undefined,
        }));
        if (sent.status === "sent") result.emails++;
      }
    } catch (e) {
      await deps.log("contracts.pdf_failed", bundle.orgId, contractId, "Signed PDF could not be made", { error: code(e) });
    }
  }

  // 3. The deposit invoice. A one-link proposal is paid on its own page
  // (Stripe Checkout), so it gets none here.
  if (bundle.kind === "proposal") {
    await deps.log("contracts.after_sign", bundle.orgId, contractId, "Finished the steps after signing", { ...result, deposit: "link" });
    return { ...result, deposit: "pending" };
  }
  try {
    const invoice = await deps.createDepositInvoice({
      orgId: bundle.orgId, quoteId: bundle.quoteId, lines: bundle.lines, depositPercent: bundle.depositPercent,
    });
    result.deposit = invoice ? "created" : "pending";
  } catch (e) {
    result.deposit = "failed";
    await deps.log("contracts.deposit_failed", bundle.orgId, contractId, "Deposit invoice could not be created", { error: code(e) });
  }
  if (result.deposit !== "created") {
    // "A signed agreement without a deposit stays on the deal."
    await deps.noteOnDeal(bundle.orgId,
      `Agreement "${bundle.title}" was signed, but no deposit invoice was issued yet. Follow up from the quote page.`)
      .catch(() => undefined);
  }
  await deps.log("contracts.after_sign", bundle.orgId, contractId, "Finished the steps after signing", { ...result });
  return result;
}

// ---------------------------------------------------------------------------
// The real outside world (the server's secret key, Storage, Resend)
// ---------------------------------------------------------------------------

type EventRow = { event: string; at: string; actor_email: string | null; ip: string | null; ip_source: string | null; user_agent: string | null };
type SignatureRow = {
  typed_name: string; method: "typed" | "drawn" | "uploaded"; drawn_png: string | null; signed_at: string;
  signer_email: string | null; consent_version: string; checks?: unknown;
};
type ItemRow = { offer_id: string; description: string | null; quantity: number; unit_price_cents: number | null; position: number; offers: { name: string } | null };

export function realAfterSignDeps(): AfterSignDeps {
  const admin = createAdminClient();
  // The seal key store (public.seal_keys), read once per run.
  const store: SealKeyStore = {
    async active() {
      const { data } = await admin.from("seal_keys").select("id, certificate_pem, private_key_sealed, vault_key")
        .is("retired_at", null).maybeSingle();
      return (data as SealKeyRow | null) ?? null;
    },
    async add(row) {
      const { error } = await admin.from("seal_keys").insert(row);
      if (error?.code === "23505") return false; // another server added one first
      if (error) throw new Error(`seal_key_${error.code ?? "error"}`);
      return true;
    },
  };
  let cached: ReturnType<typeof getSealer> | null = null;
  const sealer = () => (cached ??= getSealer(store));
  return {
    async load(contractId) {
      const { data: c } = await admin
        .from("contracts")
        .select("id, org_id, quote_id, template_key, title, body, sha256, status, signed_pdf_file_id, organizations(name), quotes(source, deposit_percent, client_legal_name, countersignature_id, countersigned_at, proposal_number, title, signer_name, signer_title, signer_email, client_entity, total_cents, quote_items(offer_id, description, quantity, unit_price_cents, position, offers(name)))")
        .eq("id", contractId)
        .maybeSingle();
      if (!c || c.status !== "signed") return null;
      const [{ data: sig }, { data: events }] = await Promise.all([
        admin.from("signatures").select("typed_name, method, drawn_png, signed_at, signer_email, consent_version, checks")
          .eq("contract_id", contractId).order("signed_at", { ascending: false }).limit(1).maybeSingle(),
        admin.from("signature_events").select("event, at, actor_email, ip, ip_source, user_agent")
          .eq("contract_id", contractId).order("at", { ascending: true }),
      ]);
      if (!sig) return null;
      const s = sig as SignatureRow;
      const quote = c.quotes as unknown as {
        source: string; deposit_percent: number; client_legal_name: string | null; countersignature_id: string | null;
        countersigned_at: string | null; quote_items: ItemRow[];
        proposal_number: number | null; title: string; signer_name: string | null; signer_title: string | null;
        signer_email: string | null; client_entity: string | null; total_cents: number;
      };
      const kind = c.template_key === "miodio_proposal" ? "proposal" : "portal";
      // An online order is finished once MioDio signed it too, after the
      // payment (src/lib/orders/signing.ts), so its copy carries both signatures.
      if (quote.source === "buy_online" && kind === "proposal" && !quote.countersignature_id) return null;
      // A proposal's countersignature: the adopted picture, or none for a
      // test proposal issued before one was adopted (printed as SAMPLE).
      let countersign: SignedBundle["countersign"];
      let proposal: SignedBundle["proposal"];
      if (kind === "proposal") {
        proposal = proposalFacts(quote, s);
        const { data: cs } = quote.countersignature_id
          ? await admin.from("countersignatures").select("image_png").eq("id", quote.countersignature_id).maybeSingle()
          : { data: null };
        const day = dayInNewYork(quote.countersigned_at ?? s.signed_at);
        countersign = {
          png: (cs?.image_png as string | undefined) ?? null, name: COUNTERSIGNER.name, title: COUNTERSIGNER.title,
          date: longDate(day),
        };
      }
      return {
        kind,
        countersign,
        proposal,
        contractId: c.id as string,
        orgId: c.org_id as string,
        quoteId: c.quote_id as string,
        title: c.title as string,
        body: c.body as string,
        sha256: c.sha256 as string,
        clientCompany: (kind === "proposal" ? quote.client_legal_name : null)
          ?? (c.organizations as unknown as { name: string } | null)?.name ?? "Client",
        hasPdf: c.signed_pdf_file_id !== null,
        depositPercent: quote.deposit_percent,
        lines: [...quote.quote_items].sort((a, b) => a.position - b.position).map((i) => ({
          offerId: i.offer_id,
          description: i.description ?? i.offers?.name ?? "Service",
          // Billing wants each line's full amount; it takes the deposit share itself.
          amountCents: i.quantity * (i.unit_price_cents ?? 0),
        })),
        signature: {
          typedName: s.typed_name, method: s.method, drawnPng: s.drawn_png, signedAt: s.signed_at,
          email: s.signer_email, consentVersion: s.consent_version,
        },
        events: ((events ?? []) as EventRow[])
          // "downloaded" happens after the PDF exists, so it is not printed.
          .filter((e) => e.event !== "downloaded")
          .map((e) => ({ event: e.event, at: e.at, who: e.actor_email, ip: e.ip, ipSource: e.ip_source, userAgent: e.user_agent })),
      };
    },
    async savePdf(bundle, bytes, fileName, seal) {
      // The first folder is the company id, like every client file.
      const path = `${bundle.orgId}/agreements/${bundle.contractId}.pdf`;
      const { error: upload } = await admin.storage.from("org-files")
        .upload(path, bytes, { contentType: "application/pdf", upsert: true });
      if (upload) throw new Error("upload");
      const { error } = seal
        ? await admin.rpc("server_attach_sealed_pdf", {
          p_contract: bundle.contractId, p_path: path, p_name: fileName, p_sha256: sha256Hex(bytes), p_size: bytes.length,
          p_cert_sha256: seal.certSha256, p_timestamp_at: seal.timestamp?.at ?? null,
          p_timestamp_authority: seal.timestamp?.authority ?? null,
        })
        : await admin.rpc("server_attach_signed_pdf", {
          p_contract: bundle.contractId, p_path: path, p_name: fileName, p_sha256: sha256Hex(bytes), p_size: bytes.length,
        });
      if (error) throw new Error(`attach_${error.code ?? "error"}`);
    },
    sendEmail: (email) => sendEmail(email),
    sealCertificate: async () => (await sealer()).certSha256,
    async seal(doc) {
      const s = await sealer();
      const sealed = await sealPdf(doc, s, {
        reason: "Signed agreement sealed by MioDio LLC",
      });
      return { bytes: sealed.bytes, certSha256: s.certSha256, timestamp: sealed.timestamp };
    },
    verifyUrl: `${(process.env.PAY_URL || "https://pay.miodiollc.com").replace(/\/$/, "")}/verify`,
    proposalLink: (quoteId) => openProposalLink(adminLinkReader(admin), quoteId),
    createDepositInvoice,
    async noteOnDeal(orgId, text) {
      // The company's newest open deal, if it has one.
      const { data: deal } = await admin.from("deals").select("id").eq("org_id", orgId).is("closed_at", null)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!deal) return;
      await admin.from("crm_activities").insert({ deal_id: deal.id, org_id: orgId, kind: "note", body: text });
    },
    async log(action, orgId, contractId, summary, details = {}) {
      await admin.rpc("log_audit_event", {
        p_action: action, p_org: orgId, p_target_table: "contracts", p_target_id: contractId, p_summary: summary, p_details: details,
      });
    },
  };
}

// The signed PDF's file name, from the agreement's title, such as
// "Proposal MD-1001, NDA and Terms of Service - signed.pdf". Characters that
// file systems refuse (/ \ : * ? " < > |) are dropped. A title with nothing
// left falls back to the agreement id.
export function signedFileName(title: string, contractId: string): string {
  const clean = title.replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return clean ? `${clean} - signed.pdf` : `Signed agreement ${contractId.slice(0, 8)}.pdf`;
}

// What a proposal's designed PDF shows on its cover and Acceptance page,
// from the quote and the signature (its "checks" record keeps each signed
// document's version and fingerprint).
type ProposalQuote = {
  proposal_number: number | null; title: string; client_legal_name: string | null; client_entity: string | null;
  signer_name: string | null; signer_title: string | null; signer_email: string | null; total_cents: number;
};
type Documents = {
  proposal?: string;
  nda?: { version?: string; sha256?: string };
  terms?: { version?: string; sha256?: string };
};
export function proposalFacts(q: ProposalQuote, s: { typed_name: string; signer_email: string | null; checks?: unknown }): NonNullable<PdfInput["proposal"]> {
  const ticked = (s.checks as { confirmations?: { text: string; at: string }[] } | null)?.confirmations;
  const docs = ((s.checks as { documents?: Documents } | null)?.documents ?? {}) as Documents;
  const number = proposalLabel(q.proposal_number);
  const documents: { title: string; version: string; sha256: string }[] = [];
  if (docs.proposal) documents.push({ title: `Proposal ${number}`, version: "as issued", sha256: docs.proposal });
  if (docs.nda?.sha256) documents.push({ title: "MioDio Mutual Non-Disclosure Agreement", version: docs.nda.version ?? "", sha256: docs.nda.sha256 });
  if (docs.terms?.sha256) documents.push({ title: "MioDio Terms of Service", version: docs.terms.version ?? "", sha256: docs.terms.sha256 });
  return {
    number,
    title: q.title,
    signer: { name: q.signer_name ?? s.typed_name, title: q.signer_title, email: q.signer_email ?? s.signer_email },
    client: { name: q.client_legal_name ?? "Client", entity: q.client_entity },
    totalCents: Number(q.total_cents),
    termsVersion: docs.terms?.version ?? TERMS_VERSION,
    ...(Array.isArray(ticked) && ticked.length ? { confirmations: ticked } : {}),
    boxesCoverAll: (s.checks as { boxesCoverAll?: boolean } | null)?.boxesCoverAll === true,
    documents,
  };
}
