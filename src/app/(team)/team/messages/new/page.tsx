// Start a conversation with a client (/team/messages/new). The client's
// workspace links here with ?org=<company id>, which picks that client in the
// list. Past clients are not offered. The database checks again that the
// person may write to the chosen company (messages.use) when the form is sent.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listInboxOrgs } from "@/lib/team-inbox/queries";
import { NewThreadForm } from "@/components/team-inbox/new-thread-form";
import { Empty, PageHeader } from "@/components/team/parts";
import { BackIcon } from "@/components/client/icons";

export default async function NewTeamThreadPage({ searchParams }: PageProps<"/team/messages/new">) {
  await guardPage("/team/messages/new");
  const org = (await searchParams).org;
  const t = await getTranslations("teamInbox");
  const orgs = (await listInboxOrgs()).filter((o) => o.status !== "past");
  // Only pick a company from the address if it is one of the person's own.
  const initialOrg = orgs.find((o) => o.id === org)?.id;

  return (
    <div className="mx-auto w-full max-w-2xl">
      <Link href="/team/messages" className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("thread.back")}
      </Link>
      <PageHeader eyebrow={t("eyebrow")} title={t("new.title")} summary={t("new.intro")} />
      {orgs.length === 0
        ? <Empty>{t("new.noClients")}</Empty>
        : <NewThreadForm orgs={orgs.map((o) => ({ id: o.id, name: o.name }))} initialOrg={initialOrg} />}
    </div>
  );
}
