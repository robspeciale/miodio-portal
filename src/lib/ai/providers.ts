// One call shape for every AI provider (Build spec, "AI specifics").
//
// callModel() takes the same request for every AI company and
// returns the same answer: the text, the tokens with cached tokens apart, and
// the time to the first words of the reply. It uses the Vercel AI SDK
// ("ai" package, version 7) with one small provider package per company:
//   @ai-sdk/anthropic  createAnthropic({ apiKey })
//   @ai-sdk/openai     createOpenAI({ apiKey })
//   @ai-sdk/google     createGoogleGenerativeAI({ apiKey })
// Companies added on the Providers page (they have a baseUrl) all go through
//   @ai-sdk/openai-compatible  createOpenAICompatible({ baseURL, apiKey })
// which speaks OpenAI's "chat completions" format to any address. Because a
// person typed that address, those calls use guarded-fetch: it looks up where
// the name leads at the moment it connects and refuses private and internal
// addresses, so the server can never be pointed at its own network.
// The API key is passed in for each call. It comes from the sealed store
// (src/lib/ai/keys.ts), NEVER from an environment variable, and it is not
// kept after the call.
//
// Prompt caching: the fixed instructions always lead the request, so each
// provider can reuse them between replies. OpenAI and Google do that by
// themselves for a repeated start of a request; Anthropic needs a marker
// (cacheControl "ephemeral") on the instructions.
//
// The SDK's own retries are switched off (maxRetries 0): src/lib/ai/run.ts
// decides when to retry and when to use the backup model.
import "server-only";
import { APICallError, streamText, type ModelMessage, type SystemModelMessage } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createGuardedFetch } from "guarded-fetch";
import type { AiProvider } from "./jobs";
import type { TokenCounts } from "./cost";

// One message of the conversation (the fixed instructions go separately).
export type AiMessage = { role: "user" | "assistant"; content: string };

export type ModelRequest = {
  provider: AiProvider;
  // The API address of a company added on the Providers page; empty for the
  // three built-in ones.
  baseUrl?: string | null;
  apiModelId: string;        // e.g. "claude-opus-5-5"
  apiKey: string;
  instructions: string;      // the fixed instructions: they lead every request
  messages: AiMessage[];
  maxOutputTokens?: number;
  timeoutMs?: number;        // the longest the whole answer may take (60 seconds when left out)
  // The longest to wait for the first sign of an answer. A company that stays
  // silent this long is given up at once, instead of after timeoutMs.
  firstWordsMs?: number;
  // Ask the model to think only a little before it answers. Google's models
  // think a lot otherwise, and that counts toward maxOutputTokens: in the test
  // of December 31, 2026 they often used it all up and sent no answer.
  // Google only: Claude, the backup, already answers fast enough.
  thinkLittle?: boolean;
};

export type ModelAnswer = { text: string; tokens: TokenCounts; firstReplyMs: number | null };

// What went wrong with a call, in the words the retry rule needs:
//   timeout     no answer in time
//   rate_limit  the provider said "too many requests" (HTTP 429)
//   provider    the provider had a problem (HTTP 5xx, overloaded, network)
//   rejected    the provider refused the request (bad key, bad request):
//               trying again would give the same answer
export type FailureKind = "timeout" | "rate_limit" | "provider" | "rejected";
export class ModelCallError extends Error {
  constructor(public readonly kind: FailureKind, public readonly status?: number) {
    // The message names the kind only: never the key, the prompt or the reply.
    super(`AI call failed: ${kind}${status ? ` (${status})` : ""}`);
  }
}

// A call function. The real one is below; tests pass pretend ones.
export type CallModel = (request: ModelRequest) => Promise<ModelAnswer>;

// One guarded fetch for the whole server, so its connections are reused.
const guardedFetch = createGuardedFetch();

// The provider's language model for one call, built with this call's key.
function languageModel({ provider, baseUrl, apiModelId, apiKey }: ModelRequest) {
  if (baseUrl) {
    return createOpenAICompatible({
      name: provider, baseURL: baseUrl, apiKey, fetch: guardedFetch,
      // Asks for the token counts at the end of a streamed reply. Mistral
      // always sends them and does not document this setting.
      includeUsage: new URL(baseUrl).hostname !== "api.mistral.ai",
    })(apiModelId);
  }
  switch (provider) {
    case "anthropic":
      return createAnthropic({ apiKey })(apiModelId);
    case "openai":
      return createOpenAI({ apiKey })(apiModelId);
    case "google":
      return createGoogleGenerativeAI({ apiKey })(apiModelId);
    default:
      throw new ModelCallError("rejected");   // an added company without an address
  }
}

// The fixed instructions as a system message, marked for Anthropic's cache.
// (The marker is ignored by the other providers.)
function instructionsMessage(provider: AiProvider, text: string): SystemModelMessage {
  return provider === "anthropic"
    ? { role: "system", content: text, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } }
    : { role: "system", content: text };
}

// Sorts any error from the SDK into one of the kinds above.
export function classifyError(error: unknown): ModelCallError {
  if (error instanceof ModelCallError) return error;
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    if (status === 429) return new ModelCallError("rate_limit", status);
    if (status === 408) return new ModelCallError("timeout", status);
    if ((status !== undefined && status >= 500) || (status === undefined && error.isRetryable)) {
      return new ModelCallError("provider", status);
    }
    return new ModelCallError(error.isRetryable ? "provider" : "rejected", status);
  }
  const name = (error as { name?: unknown })?.name;
  if (name === "AbortError" || name === "TimeoutError") return new ModelCallError("timeout");
  // Anything else (a dropped connection, an unexpected answer): a provider problem.
  return new ModelCallError("provider");
}

// The least thinking a Google model accepts. Gemini Helium also takes
// "minimal": in the test of December 31, 2026 (15 answers each) it then
// skipped thinking, its slowest answer took 4 seconds instead of 12, and
// every answer was complete. Other Google models can refuse "minimal", so
// they get "low".
const leastThinking = (apiModelId: string) => (apiModelId === "gemini-helium" ? "minimal" as const : "low" as const);

// The real call. Streams the reply only to time the first words; the
// caller gets the whole text at the end.
export const callModel: CallModel = async (request) => {
  const started = Date.now();
  let firstReplyMs: number | null = null;
  let text = "";
  try {
    const result = streamText({
      model: languageModel(request),
      instructions: instructionsMessage(request.provider, request.instructions),
      messages: request.messages as ModelMessage[],
      maxOutputTokens: request.maxOutputTokens,
      // Extra settings that only one company understands.
      providerOptions: request.thinkLittle && request.provider === "google"
        ? { google: { thinkingConfig: { thinkingLevel: leastThinking(request.apiModelId) } } } : undefined,
      maxRetries: 0,
      // Errors arrive in the stream below. Without this line the SDK also
      // prints the company's whole answer to the server log.
      onError: () => {},
      timeout: { totalMs: request.timeoutMs ?? 60_000, firstChunkMs: request.firstWordsMs },
    });
    let usage: Awaited<typeof result.usage> | null = null;
    for await (const part of result.stream) {
      if (part.type === "text-delta") {
        if (firstReplyMs === null && part.text) firstReplyMs = Date.now() - started;
        text += part.text;
      } else if (part.type === "error") {
        throw part.error;
      } else if (part.type === "abort") {
        // One of the time limits above ran out. The SDK reports that as a
        // stopped stream, not as an error.
        throw new ModelCallError("timeout");
      } else if (part.type === "finish") {
        usage = part.totalUsage;
      }
    }
    if (!usage) throw new ModelCallError("provider");
    // inputTokens counts every input token; the details split off the ones
    // read from the cache. Tokens written to the cache are fresh input.
    const cached = usage.inputTokenDetails?.cacheReadTokens ?? 0;
    const input = Math.max((usage.inputTokens ?? 0) - cached, 0);
    let output = usage.outputTokens ?? 0;
    if (request.baseUrl) {
      // Some companies (xAI, for one) leave the model's thinking out of the
      // output count but bill for it. Their total does include it, so the
      // output is at least "total minus input".
      const total = (usage.raw as { total_tokens?: unknown } | undefined)?.total_tokens;
      if (typeof total === "number") output = Math.max(output, total - (usage.inputTokens ?? 0));
    }
    return { text, firstReplyMs, tokens: { inputTokens: input, cachedInputTokens: cached, outputTokens: output } };
  } catch (error) {
    throw classifyError(error);
  }
};
