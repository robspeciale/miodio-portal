// TEMPORARY, never merged: asks the website chat's AI for answers to one
// made-up sales chat, through the portal's own code, on a private preview of
// the staging portal. Needs a one-time code; the file holds its fingerprint.
// No key is ever returned or logged.
import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { runAiJob } from "@/lib/ai/run";
import { supabaseIntakeStore } from "@/lib/intake/store";
import { FIT_RULES_KEY } from "@/lib/intake/chat";
import { chatInstructions, priceCheck, readChatData, splitAnswer } from "@/lib/intake/format";
import { paceNote } from "@/lib/intake/pace";
import chatFile from "./chat.json";

export const maxDuration = 120;
const CODE = "87d27a391722a42c333688b0863e454d5a79630cce48da738084ecff59d1746d";
const chat = chatFile as { role: "user" | "assistant"; content: string }[];

export async function GET(request: Request) {
  const sha = createHash("sha256").update(new URL(request.url).searchParams.get("code") ?? "").digest();
  if (process.env.VERCEL_ENV !== "preview" || !timingSafeEqual(sha, Buffer.from(CODE, "hex"))) return new Response("Not found", { status: 404 });
  const store = supabaseIntakeStore(createAdminClient());
  const [rules, offers] = await Promise.all([store.loadPrompt(FIT_RULES_KEY), store.loadOffers()]);
  const answers = await Promise.all([1, 5, 9, 10, 11].map(async (n) => {
    const upTo = chat.slice(0, 2 * n - 1), note = paceNote(n), started = Date.now();
    const r = await runAiJob({
      job: "intake_chat", instructions: chatInstructions(rules!.body, offers), maxOutputTokens: 2000, someoneWaits: true,
      messages: [...upTo, ...(note ? [{ role: "user" as const, content: note }] : [])],
    });
    if ("paused" in r) return { n, paused: r.reason };
    const { reply, json } = splitAnswer(r.text);
    const typed = upTo.filter((m) => m.role === "user").map((m) => m.content).join("\n");
    return { n, model: r.modelName, backup: r.isBackup, ms: Date.now() - started, output: r.tokens.outputTokens, cents: r.costMicroUsd / 10_000,
      complete: !!reply && json !== null && priceCheck(reply, readChatData(json, offers), offers, typed).ok, reply };
  }));
  return Response.json(answers, { headers: { "cache-control": "no-store" } });
}
