// TEMPORARY, never merged: times the website chat's AI on one made-up sales
// chat, on a private preview of the staging portal. Needs a one-time code;
// the file holds its fingerprint. No key is ever returned or logged.
import { createHash, timingSafeEqual } from "node:crypto";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { streamText } from "ai";
import { createAdminClient } from "@/lib/supabase/admin";
import { supabaseAiStore } from "@/lib/ai/store";
import { supabaseIntakeStore } from "@/lib/intake/store";
import { FIT_RULES_KEY } from "@/lib/intake/chat";
import { chatInstructions, splitAnswer } from "@/lib/intake/format";
import { paceNote } from "@/lib/intake/pace";
import chatFile from "./chat.json";

export const maxDuration = 120;
const CODE = "8baad4dc85d4b433228d6b61e3fb8acb1ab88c1743889243b0b230f2d95a34c6";
const chat = chatFile as { role: "user" | "assistant"; content: string }[];

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const sha = createHash("sha256").update(q.get("code") ?? "").digest();
  if (process.env.VERCEL_ENV !== "preview" || !timingSafeEqual(sha, Buffer.from(CODE, "hex"))) return new Response("Not found", { status: 404 });
  const db = createAdminClient(), ai = supabaseAiStore(db), store = supabaseIntakeStore(db);
  const [rules, offers, apiKey] = await Promise.all([store.loadPrompt(FIT_RULES_KEY), store.loadOffers(), ai.providerKey("google")]);
  if (q.get("v") === "db") { // how long one database lookup takes
    const ms: number[] = [];
    for (let i = 0; i < 10; i++) { const t = Date.now(); await ai.loadSettings(); ms.push(Date.now() - t); }
    const t = Date.now(); await ai.providerKey("google");
    return Response.json({ region: process.env.VERCEL_REGION, lookup: ms, key: Date.now() - t });
  }
  const [level, tier] = (q.get("v") ?? "low").split("-");
  const answers = await Promise.all([1, 3, 5, 9, 11].map(async (n) => {
    const upTo = chat.slice(0, 2 * n - 1), note = paceNote(n), started = Date.now();
    let first: number | null = null, words: number | null = null, text = "";
    try {
      const r = streamText({
        model: createGoogleGenerativeAI({ apiKey: apiKey! })("gemini-helium"),
        instructions: chatInstructions(rules!.body, offers), maxOutputTokens: 2000, maxRetries: 0, onError: () => {},
        messages: [...upTo, ...(note ? [{ role: "user" as const, content: note }] : [])],
        providerOptions: { google: { thinkingConfig: { thinkingLevel: level as "low" }, ...(tier ? { serviceTier: tier as "priority" } : {}) } },
      });
      for await (const p of r.stream) {
        if (p.type === "error") throw p.error;
        if (p.type !== "text-delta") continue;
        text += p.text; first ??= Date.now() - started;
        if (words === null && text.includes("```")) words = Date.now() - started;
      }
      const u = await r.usage;
      return { n, first, words, total: Date.now() - started, input: u.inputTokens, cached: u.inputTokenDetails?.cacheReadTokens, out: u.outputTokens, think: u.outputTokenDetails?.reasoningTokens, ok: splitAnswer(text).json !== null, reply: splitAnswer(text).reply };
    } catch (e) { return { n, error: String((e as Error).message).slice(0, 200) }; }
  }));
  return Response.json(answers, { headers: { "cache-control": "no-store" } });
}
