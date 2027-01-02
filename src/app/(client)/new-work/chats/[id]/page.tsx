// One of the customer's own chats, to read back (/new-work/chats/<id>). Only
// theirs: my_chats() gives nobody else's.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { requester } from "@/lib/new-work/requester";
import { myChats } from "@/lib/orders/portal";
import { Card } from "@/components/client/parts";

export default async function ChatPage({ params }: PageProps<"/new-work/chats/[id]">) {
  await guardPage("/new-work");
  const { id } = await params;
  const t = await getTranslations("orderNew");
  const format = await getFormatter();
  const [who, chats] = await Promise.all([requester(), myChats()]);
  const chat = chats.find((c) => c.id === id);
  return (
    <>
      <p className="mb-4"><Link href="/new-work" className="text-blue hover:underline">← {t("chats.back")}</Link></p>
      <Card title={chat ? format.dateTime(new Date(chat.createdAt), { dateStyle: "long" }) : t("chats.title")}>
        {!chat ? <p className="text-ink-2">{t("chats.notFound")}</p> : (
          <>
            <ol className="flex flex-col gap-3">
              {chat.entries.map((e, i) => (
                <li key={i} className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 ${e.role === "user" ? "self-end bg-blue text-white" : "self-start border border-hair bg-surface-2"}`}>
                  <span className="sr-only">{e.role === "user" ? t("chat.you") : t("chat.ai")}: </span>{e.text}
                </li>
              ))}
            </ol>
            {who && chat.own && chat.orgId === who.orgId && (
              <Link href={`/new-work?chat=${chat.id}`} className="mt-6 inline-flex min-h-11 items-center rounded-full bg-blue px-5 font-medium text-white hover:opacity-90">{t("chats.continue")}</Link>
            )}
          </>
        )}
      </Card>
    </>
  );
}
