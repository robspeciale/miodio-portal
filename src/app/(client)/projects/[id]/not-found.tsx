// Shown when a project does not exist or belongs to another company
// (the two cases look the same on purpose, so nothing leaks).
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Card } from "@/components/client/parts";
import { BackIcon } from "@/components/client/icons";

export default async function ProjectNotFound() {
  const t = await getTranslations("client.notFound");
  return (
    <Card>
      <h1 className="font-display text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="mt-2 text-ink-2">{t("body")}</p>
      <Link href="/projects" className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-blue hover:underline">
        <BackIcon />
        {t("back")}
      </Link>
    </Card>
  );
}
