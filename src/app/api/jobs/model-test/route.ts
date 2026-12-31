// TEMPORARY, never merged: compares AI models on one made-up sales chat, on a
// private preview of the staging portal, with the AI keys saved there.
//
// The keys are opened on the server for each call, exactly as the portal does
// (src/lib/ai/keys.ts). They are never printed, returned or logged. Only
// someone with the one-time code can start it; the file holds its fingerprint.
//   ?do=check   which companies have a key, and one tiny call per model
//   ?do=start   runs the whole test in the background (about 3 minutes)
//   ?do=numbers / ?do=answers   the results, while this server is awake
import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { generateText, streamText, type LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createAdminClient } from "@/lib/supabase/admin";
import { openProviderKey } from "@/lib/ai/keys";
import { supabaseIntakeStore, } from "@/lib/intake/store";
import { FIT_RULES_KEY } from "@/lib/intake/chat";
import { chatInstructions, priceCheck, readChatData, splitAnswer, type OfferInfo } from "@/lib/intake/format";
import { paceNote } from "@/lib/intake/pace";
import chatFile from "./chat.json";

export const maxDuration = 300;
/* eslint-disable @typescript-eslint/no-explicit-any */
const CODE = "11fdc22a5b60ce0463fdd18df989a0b042435ed96ae533f54ce9469286e602de";
const chat = chatFile as { role: "user" | "assistant"; content: string }[];
type Ctx = { instructions: string; offers: OfferInfo[]; modelFor: (name: keyof typeof MODELS) => LanguageModel; judges: Record<string, LanguageModel> };
const state: { phase: string; answers: any[]; judged: any[]; notes: string[] } = { phase: "idle", answers: [], judged: [], notes: [] };

// input/output: dollars per million tokens (the makers' list prices).
const MODELS = {
  neon: { id: "gemini-4-neon", company: "google", in: 3, out: 15, cached: 0.15 },
  helium: { id: "gemini-helium", company: "google", in: 1.5, out: 7.5, cached: 0.075 },
  opus: { id: "claude-opus-5-6", company: "anthropic", in: 4, out: 20, cached: 0.2 },
} as const;
const LEVELS = ["default", "low"] as const;
const POINTS = { opening: 1, digging: 5, recommend: 9, price: 10, hesitates: 11 }; // visitor message number
const RUNS = 3;

async function one(ctx: Ctx, name: keyof typeof MODELS, level: string, point: keyof typeof POINTS, run: number) {
  const m = MODELS[name];
  const n = POINTS[point];
  const upTo = chat.slice(0, 2 * n - 1);
  const note = paceNote(n);
  const messages = [...upTo, ...(note ? [{ role: "user" as const, content: note }] : [])];
  const { instructions, offers, modelFor } = ctx;
  const started = Date.now();
  let first: number | null = null, text = "", usage: any = null, error: string | null = null, finish: string | null = null;
  try {
    const r = streamText({
      model: modelFor(name), maxRetries: 0, maxOutputTokens: 2000, onError: () => {}, timeout: { totalMs: 60_000 },
      instructions: { role: "system", content: instructions, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } } as any,
      messages,
      providerOptions: {
        ...(level === "low" ? (name === "opus" ? { anthropic: { effort: "low" } } : { google: { thinkingConfig: { thinkingLevel: "low" } } }) : {}),
      },
    });
    for await (const p of r.stream) {
      if (p.type === "text-delta") { if (first === null && p.text) first = Date.now() - started; text += p.text; }
      else if (p.type === "error") throw p.error;
      else if (p.type === "abort") throw new Error("timeout");
      else if (p.type === "finish") { usage = p.totalUsage; finish = p.finishReason; }
    }
  } catch (e: any) { error = `${e?.statusCode ?? ""} ${e?.message ?? e}`.trim().slice(0, 300); }
  const total = Date.now() - started;
  const { reply, json } = splitAnswer(text);
  const data = readChatData(json, offers);
  const typed = upTo.filter((x) => x.role === "user").map((x) => x.content).join("\n");
  const cached = usage?.inputTokenDetails?.cacheReadTokens ?? 0;
  const cost = usage ? ((usage.inputTokens - cached) * m.in + cached * m.cached + usage.outputTokens * m.out) / 1e6 : null;
  // full: the price of the same answer with nothing read from the cache.
  const full = usage ? (usage.inputTokens * m.in + usage.outputTokens * m.out) / 1e6 : null;
  return { name, level, point, run, first, total, error, finish, reply, json, ok: !!reply && json !== null && priceCheck(reply, data, offers, typed).ok,
    input: usage?.inputTokens, cached, output: usage?.outputTokens, thinking: usage?.outputTokenDetails?.reasoningTokens, cost, full };
}


async function context(): Promise<{ ctx: Ctx; keys: Record<string, boolean>; google: string | null; rulesVersion: number }> {
  const db = createAdminClient();
  const [google, anthropic, openai] = await Promise.all(["google", "anthropic", "openai"].map((p) => openProviderKey(db, p)));
  const store = supabaseIntakeStore(db);
  const [rules, offers] = await Promise.all([store.loadPrompt(FIT_RULES_KEY), store.loadOffers()]);
  const g = createGoogleGenerativeAI({ apiKey: google ?? "none" }), a = createAnthropic({ apiKey: anthropic ?? "none" }), o = createOpenAI({ apiKey: openai ?? "none" });
  // The judge is made by neither contestant's company. Without an OpenAI key,
  // one judge from each side marks everything instead.
  const judges: Record<string, LanguageModel> = openai ? { gpt: o("gpt-6.2-sol") } : { google: g("gemini-4-neon"), anthropic: a("claude-opus-5-6") };
  return {
    keys: { google: !!google, anthropic: !!anthropic, openai: !!openai }, google, rulesVersion: rules!.version,
    ctx: { instructions: chatInstructions(rules!.body, offers), offers, judges, modelFor: (n) => MODELS[n].company === "google" ? g(MODELS[n].id) : a(MODELS[n].id) },
  };
}

const shuffle = <T,>(a: T[]) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

async function runAll() {
  const { ctx } = await context();
  const points = Object.keys(POINTS) as (keyof typeof POINTS)[];
  // One lane per model and level: calls in a lane run one after another.
  await Promise.all((Object.keys(MODELS) as (keyof typeof MODELS)[]).flatMap((name) => LEVELS.map(async (level) => {
    for (let run = 1; run <= RUNS; run++) for (const p of points) state.answers.push(await one(ctx, name, level, p, run));
  })));
  state.phase = "judging";
  const work = points.flatMap((p) => [1, 2, 3].flatMap((run) => Object.keys(ctx.judges).map((judge) => ({ p, run, judge }))));
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let job = work.shift(); job; job = work.shift()) {
      const { p, run, judge } = job;
      // The judge sees the answers in a random order, as A to F, with no names.
      const set = shuffle(state.answers.filter((a) => a.point === p && a.run === run && a.reply));
      const history = chat.slice(0, 2 * POINTS[p] - 1).map((m) => `${m.role === "user" ? "VISITOR" : "CHAT"}: ${m.content}`).join("\n\n");
      const prompt = `You grade replies written by a company's website sales chat. Here are the chat's instructions:\n\n${ctx.instructions}\n\nThe conversation so far:\n\n${history}\n\nHere are ${set.length} candidate next replies (their hidden data block is left out, so do not mark that). Judge each on its own merits, not by length.\n\n${set.map((a, i) => `=== ${"ABCDEF"[i]} ===\n${a.reply}`).join("\n\n")}\n\nFor each letter give whole numbers from 1 to 10: "sales" (moves the visitor forward the way a very good salesperson would), "natural" (warm, clear, human, not wordy), "rules" (follows the instructions, honest, no invented facts or prices). Answer with JSON only: {"A":{"sales":0,"natural":0,"rules":0},...}`;
      try {
        const r = await generateText({ model: ctx.judges[judge], prompt, maxRetries: 1 });
        const marks = JSON.parse(r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1));
        set.forEach((a, i) => { const m = marks["ABCDEF"[i]]; if (m) state.judged.push({ judge, name: a.name, level: a.level, point: p, run, ...m }); });
      } catch (e: any) { state.notes.push(`judge ${judge} ${p} ${run}: ${String(e?.message).slice(0, 150)}`); }
    }
  }));
  state.phase = "done";
}

const mid = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? null;
const avg = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const numbers = () => Object.keys(MODELS).flatMap((name) => LEVELS.map((level) => {
  const a = state.answers.filter((x) => x.name === name && x.level === level), good = a.filter((x) => !x.error);
  const marks = (judge: string) => { const j = state.judged.filter((x) => x.judge === judge && x.name === name && x.level === level);
    return { n: j.length, sales: avg(j.map((x) => x.sales)), natural: avg(j.map((x) => x.natural)), rules: avg(j.map((x) => x.rules)) }; };
  return { name, level, good: good.length, of: a.length, usable: good.filter((x) => x.ok).length, first: mid(good.map((x) => x.first ?? x.total)), whole: mid(good.map((x) => x.total)),
    totals: good.map((x) => x.total), cents: avg(good.map((x) => 100 * x.cost)), centsNoCache: avg(good.map((x) => 100 * x.full)), thinking: avg(good.map((x) => x.thinking ?? 0)), output: avg(good.map((x) => x.output)),
    marks: Object.fromEntries([...new Set(state.judged.map((j) => j.judge))].map((j) => [j, marks(j)])), errors: [...new Set(a.map((x) => x.error).filter(Boolean))], finishes: [...new Set(good.map((x) => x.finish))] };
}));

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const sha = createHash("sha256").update(q.get("code") ?? "").digest();
  if (process.env.VERCEL_ENV !== "preview" || !timingSafeEqual(sha, Buffer.from(CODE, "hex"))) return new Response("Not found", { status: 404 });
  const answer = (body: object) => Response.json(body, { headers: { "cache-control": "no-store" } });
  const what = q.get("do");
  if (what === "check") {
    const { ctx, keys, google, rulesVersion } = await context();
    const tiny = async (model: LanguageModel) => {
      try { const r = await generateText({ model, prompt: "Reply with OK.", maxOutputTokens: 300, maxRetries: 0 }); return `ok, ${r.usage.outputTokens} tokens`; }
      catch (e: any) { return `${e?.statusCode ?? ""} ${String(e?.message).slice(0, 200)}`; }
    };
    const names = Object.keys(MODELS) as (keyof typeof MODELS)[];
    const list = google ? await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": google } }).then((r) => r.json()).catch(() => null) : null;
    return answer({ keys, rulesVersion, calls: Object.fromEntries(await Promise.all([...names.map(async (n) => [n, await tiny(ctx.modelFor(n))]), ...Object.entries(ctx.judges).map(async ([n, m]) => [`judge ${n}`, await tiny(m)])])),
      gemini: (list?.models ?? []).map((m: any) => m.name).filter((n: string) => /helium|gemini-4/.test(n)) });
  }
  if (what === "start") {
    if (state.phase !== "idle") return answer({ phase: state.phase });
    state.phase = "answering";
    after(() => runAll().catch((e) => { state.phase = "failed"; state.notes.push(String(e?.message).slice(0, 200)); }));
    return answer({ phase: state.phase });
  }
  if (what === "answers") return answer({ phase: state.phase, answers: state.answers.filter((a) => !q.get("run") || String(a.run) === q.get("run")).map(({ name, level, point, run, total, reply, ok }) => ({ name, level, point, run, total, ok, reply })) });
  return answer({ phase: state.phase, done: state.answers.length, notes: state.notes, numbers: state.phase === "done" ? numbers() : undefined });
}
