// /team/ai: opens the Spending page, the one every AI reader may see.
import { redirect } from "next/navigation";
import { guardPage } from "@/lib/auth/session";

export default async function AiHome() {
  await guardPage("/team/ai");
  redirect("/team/ai/spending");
}
