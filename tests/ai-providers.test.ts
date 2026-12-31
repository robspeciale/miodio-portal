// Unit tests for the one call shape (src/lib/ai/providers.ts). The provider
// packages are replaced by the AI SDK's own pretend model (MockLanguageModelV4),
// so no request leaves the machine. Checks: the key is passed in per call,
// the fixed instructions lead the request (marked for Anthropic's cache),
// cached tokens come back apart from fresh ones, the time to the first words
// is measured, and errors are sorted for the retry rule.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";

vi.mock("server-only", () => ({}));

// The model each provider package hands out, and the keys it was given.
const seen = vi.hoisted(() => ({ keys: [] as { provider: string; apiKey: string; model: string }[], model: null as unknown }));
vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: ({ apiKey }: { apiKey: string }) => (model: string) => {
    seen.keys.push({ provider: "anthropic", apiKey, model });
    return seen.model;
  },
}));
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: ({ apiKey }: { apiKey: string }) => (model: string) => {
    seen.keys.push({ provider: "openai", apiKey, model });
    return seen.model;
  },
}));
vi.mock("@ai-sdk/google", () => ({
  createGoogleGenerativeAI: ({ apiKey }: { apiKey: string }) => (model: string) => {
    seen.keys.push({ provider: "google", apiKey, model });
    return seen.model;
  },
}));

import { callModel, classifyError, ModelCallError } from "../src/lib/ai/providers";

// A reply streamed in two pieces, reporting 1,200 input tokens of which
// 1,000 were read from the cache, and 30 output tokens.
function replyModel() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "Hello" },
          { type: "text-delta", id: "t", delta: " there" },
          { type: "text-end", id: "t" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 1200, noCache: 200, cacheRead: 1000, cacheWrite: 0 },
              outputTokens: { total: 30, text: 30, reasoning: 0 },
            },
          },
        ],
      }),
    }),
  });
}

const request = (provider: "anthropic" | "openai" | "google") => ({
  provider, apiModelId: "some-model", apiKey: `key-for-${provider}`,
  instructions: "FIXED INSTRUCTIONS", messages: [{ role: "user" as const, content: "Hi" }],
});

describe("callModel", () => {
  beforeEach(() => {
    seen.keys = [];
  });

  it("asks a Google model to think only a little when the answer is wanted quickly", async () => {
    const model = replyModel();
    seen.model = model;
    await callModel({ ...request("google"), thinkLittle: true });
    expect(model.doStreamCalls[0].providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: "low" } } });
  });

  it("asks Gemini Helium not to think at all, which other Google models can refuse", async () => {
    const model = replyModel();
    seen.model = model;
    await callModel({ ...request("google"), apiModelId: "gemini-helium", thinkLittle: true });
    expect(model.doStreamCalls[0].providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: "minimal" } } });
  });

  it("leaves the thinking alone otherwise, and for the other companies", async () => {
    const model = replyModel();
    seen.model = model;
    await callModel(request("google"));
    await callModel({ ...request("anthropic"), thinkLittle: true });
    expect(model.doStreamCalls.map((c) => c.providerOptions?.google)).toEqual([undefined, undefined]);
  });

  it("returns the text, tokens with cached ones apart, and the time to first reply", async () => {
    const model = replyModel();
    seen.model = model;
    const answer = await callModel(request("anthropic"));
    expect(answer.text).toBe("Hello there");
    expect(answer.tokens).toEqual({ inputTokens: 200, cachedInputTokens: 1000, outputTokens: 30 });
    expect(answer.firstReplyMs).toBeGreaterThanOrEqual(0);
  });

  it("passes this call's key to the provider, never one from the environment", async () => {
    for (const provider of ["anthropic", "openai", "google"] as const) {
      seen.model = replyModel();
      await callModel(request(provider));
    }
    expect(seen.keys).toEqual([
      { provider: "anthropic", apiKey: "key-for-anthropic", model: "some-model" },
      { provider: "openai", apiKey: "key-for-openai", model: "some-model" },
      { provider: "google", apiKey: "key-for-google", model: "some-model" },
    ]);
  });

  it("puts the fixed instructions first, marked for Anthropic's prompt cache", async () => {
    const model = replyModel();
    seen.model = model;
    await callModel(request("anthropic"));
    const prompt = model.doStreamCalls[0].prompt;
    expect(prompt[0]).toMatchObject({
      role: "system", content: "FIXED INSTRUCTIONS",
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    });
    expect(prompt[1]).toMatchObject({ role: "user" });
  });

  it("sorts provider errors for the retry rule", async () => {
    const api = (statusCode: number | undefined, isRetryable = false) =>
      new APICallError({ message: "x", url: "https://api.example", requestBodyValues: {}, statusCode, isRetryable });
    expect(classifyError(api(429)).kind).toBe("rate_limit");
    expect(classifyError(api(503, true)).kind).toBe("provider");
    expect(classifyError(api(500)).kind).toBe("provider");
    expect(classifyError(api(401)).kind).toBe("rejected");
    expect(classifyError(api(400)).kind).toBe("rejected");
    expect(classifyError(Object.assign(new Error("t"), { name: "TimeoutError" })).kind).toBe("timeout");
    expect(classifyError(new Error("socket hang up")).kind).toBe("provider");
    // The message names the kind only: never a key or any text.
    expect(new ModelCallError("rate_limit", 429).message).toBe("AI call failed: rate_limit (429)");
  });

  it("turns a failing stream into a ModelCallError", async () => {
    seen.model = new MockLanguageModelV4({
      doStream: async () => {
        throw new APICallError({ message: "overloaded", url: "https://api.example", requestBodyValues: {}, statusCode: 529, isRetryable: true });
      },
    });
    await expect(callModel(request("anthropic"))).rejects.toMatchObject({ kind: "provider" });
  });

  // A company that accepts the request and then says nothing. Like the real
  // connection, it stops when the call is given up.
  const silentModel = (first: string[] = []) => new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t" });
          for (const delta of first) controller.enqueue({ type: "text-delta", id: "t", delta });
          abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason));
        },
      }),
    }),
  });

  it("gives up on a silent company after firstWordsMs, as a timeout", async () => {
    seen.model = silentModel();
    const started = Date.now();
    await expect(callModel({ ...request("google"), firstWordsMs: 50, timeoutMs: 5_000 })).rejects.toMatchObject({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("calls an answer that never finishes a timeout, not a provider problem", async () => {
    seen.model = silentModel(["Hello"]);
    await expect(callModel({ ...request("google"), firstWordsMs: 50, timeoutMs: 200 })).rejects.toMatchObject({ kind: "timeout" });
  });
});
