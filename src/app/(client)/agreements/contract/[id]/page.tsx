// One agreement (/agreements/contract/<id>): the frozen text exactly as it
// will be signed, its fingerprint, the signing record, and:
//   * for the Owner, while it waits: the consent and the signature form;
//   * once signed: the download link for the signed PDF (both sides).
// Opening the page records "viewed" in the signing record (once per person,
// client people only; see ViewMarker).
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { getAuth, guardPage } from "@/lib/auth/session";
import { getContract } from "@/lib/agreements/queries";
import { adminLinkReader, openProposalLink } from "@/lib/agreements/proposal-issue";
import { createAdminClient } from "@/lib/supabase/admin";
import { Card } from "@/components/client/parts";
import { EventTrail, StatusPill } from "@/components/agreements/parts";
import { SignPanel } from "@/components/agreements/sign-panel";
import { ViewMarker } from "@/components/agreements/view-marker";

export default async function ContractPage({ params }: PageProps<"/agreements/contract/[id]">) {
  const { id } = await params;
  await guardPage(`/agreements/contract/${id}`);
  const t = await getTranslations("agreements.client");
  const format = await getFormatter();
  const found = await getContract(id);
  const back = <Link href="/agreements" className="text-sm text-ice hover:underline"><span aria-hidden="true">← </span>{t("back")}</Link>;
  if (!found) return <div className="flex flex-col gap-4">{back}<Card><p className="text-ink-2">{t("notFound")}</p></Card></div>;

  const { contract, events, signatures } = found;
  const { supabase } = await getAuth();
  const maySign = contract.status === "awaiting_signature"
    && (await supabase.rpc("can_as_owner", { perm: "contracts.sign", target_org: contract.org_id })).data === true;

  // The order's own page: pay the rest, see the work, or cancel. It asks the
  // signer for an emailed code, so the link alone opens nothing.
  const orderPage = contract.status === "signed" && contract.quote_id
    ? await openProposalLink(adminLinkReader(createAdminClient()), contract.quote_id) : null;

  return (
    <div className="flex flex-col gap-5">
      <ViewMarker contractId={contract.id} />
      {back}
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{contract.title}</h1>
        <StatusPill status={contract.status} />
      </header>
      {contract.status === "void" && contract.superseded_by && (
        <p className="text-sm text-ink-2">
          {t("replaced")} <Link href={`/agreements/contract/${contract.superseded_by}`} className="text-blue hover:underline">{t("openNewer")}</Link>
        </p>
      )}

      <Card>
        {/* The exact text, as stored and fingerprinted. */}
        <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-ink">{contract.body}</pre>
        <p className="mt-4 break-all font-mono text-xs text-ink-3">{t("fingerprint", { sha: contract.sha256 })}</p>
      </Card>

      {contract.status === "signed" && (
        <Card title={t("signedTitle")}>
          {signatures.map((s) => (
            <p key={s.id} className="text-sm text-ink-2">
              {t("signedBy", { name: s.typed_name, date: format.dateTime(new Date(s.signed_at), { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          ))}
          {contract.signed_pdf_file_id ? (
            <a href={`/agreements/contract/${contract.id}/pdf`} className="mt-3 inline-block font-medium text-blue hover:underline">{t("downloadPdf")}</a>
          ) : (
            <p className="mt-3 text-sm text-ink-3">{t("pdfPreparing")}</p>
          )}
          {orderPage && <p className="mt-3"><a href={orderPage} className="font-medium text-blue hover:underline">{t("orderPage")}</a></p>}
        </Card>
      )}

      {maySign && <SignPanel contractId={contract.id} />}
      {contract.status === "awaiting_signature" && !maySign && <Card><p className="text-ink-2">{t("ownerSigns")}</p></Card>}

      <Card title={t("trailTitle")}>
        <EventTrail events={events} />
      </Card>
    </div>
  );
}
