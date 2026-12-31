// Unit tests for AI companies added on the Providers page: what may be typed
// in the form (src/lib/ai/companies.ts) and how such a company is called
// (src/lib/ai/providers.ts). The web is replaced by a pretend answer, except
// in the last test, which proves that a private address is never reached.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The guarded fetch: a pretend one that records the request, or the real one.
const web = vi.hoisted(() => ({ real: false, answer: (): Response => new Response(), requests: [] as { url: string; headers: Headers; body: Record<string, unknown> }[] }));
vi.mock("guarded-fetch", async (original) => {
  const actual = await original<typeof import("guarded-fetch")>();
  const guarded = actual.createGuardedFetch();
  return {
    ...actual,
    createGuardedFetch: () => async (url: string, init: RequestInit) => {
      if (web.real) return guarded(url, init);
      web.requests.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      return web.answer();
    },
  };
});

import { checkBaseUrl, checkKeysUrl, COMPANY_PRESETS, customSlug, isApiModelId, looksLikeApiKey } from "../src/lib/ai/companies";
import { callModel } from "../src/lib/ai/providers";

describe("what may be typed in the form", () => {
  it("takes a public https address and tidies its end", () => {
    expect(checkBaseUrl(" https://api.example.com/v1/ ")).toBe("https://api.example.com/v1");
    expect(checkBaseUrl("https://api.example.com/v1/chat/completions")).toBe("https://api.example.com/v1");
    expect(checkKeysUrl("https://console.example.com/keys?tab=api")).toBe("https://console.example.com/keys?tab=api");
  });

  it("refuses anything else", () => {
    for (const url of ["", "api.example.com", "http://api.example.com", "javascript:alert(1)", "https://user:pw@api.example.com",
      "https://localhost/v1", "https://127.0.0.1/v1", "https://[::1]/v1", "https://2130706433/v1", "https://db.internal/v1",
      "https://api.example.com/v1?x=1", "https://api.example.com/v1#x", "https://api.exa mple.com"]) {
      expect(checkBaseUrl(url), url).toBeNull();
    }
    expect(checkKeysUrl("javascript:alert(1)")).toBeNull();
  });

  it("makes an id from a name, apart from the listed ones", () => {
    expect(customSlug("Acme AI!")).toBe("custom-acme-ai");
    expect(customSlug("xAI")).toBe("custom-xai");
    expect(customSlug("!!!")).toBeNull();
  });

  it("knows model ids in every company's style", () => {
    for (const id of ["grok-4.7", "openai/gpt-oss-120b", "@cf/meta/llama", "Qwen/Qwen3:free"]) expect(isApiModelId(id), id).toBe(true);
    for (const id of ["", "a", "two words", "<b>"]) expect(isApiModelId(id), id).toBe(false);
  });

  it("tells an API key from a model id", () => {
    // Made-up keys in the shapes the companies use.
    for (const key of [`xai-${"aB3".repeat(26)}`, `sk-proj-${"aB3_x-".repeat(8)}`, `sk-${"a1".repeat(16)}`, `gsk_${"aB3".repeat(17)}`,
      "aB3d".repeat(8), `sk-or-v1-${"a1".repeat(32)}`]) expect(looksLikeApiKey(key), key).toBe(true);
    for (const id of [...COMPANY_PRESETS.map((c) => c.modelExample), "claude-haiku-5-5-20261001", "grok-4.20-0309-non-reasoning",
      "accounts/fireworks/models/llama-v4-maverick-instruct-basic", "ft:gpt-4.1-mini-2025-04-14:my-org:custom:BXyZ12ab",
      "meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8"]) expect(looksLikeApiKey(id), id).toBe(false);
  });

  it("every listed company passes the same checks as a typed one", () => {
    for (const c of COMPANY_PRESETS) {
      expect(checkBaseUrl(c.baseUrl), c.slug).toBe(c.baseUrl);
      expect(checkKeysUrl(c.keysUrl), c.slug).toBe(c.keysUrl);
      expect(checkKeysUrl(c.pricesUrl), c.slug).toBe(c.pricesUrl);
      expect(isApiModelId(c.modelExample), c.slug).toBe(true);
    }
    expect(new Set(COMPANY_PRESETS.map((c) => c.slug)).size).toBe(COMPANY_PRESETS.length);
  });
});

// A streamed answer in OpenAI's format, ending with the token counts.
const streamed = (usage: object) => () => new Response(
  [{ choices: [{ index: 0, delta: { role: "assistant", content: "Hello" } }] },
    { choices: [{ index: 0, delta: { content: " there" }, finish_reason: "stop" }] },
    { choices: [], usage }]
    .map((part) => `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "m", ...part })}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } });

const call = (baseUrl: string) => callModel({
  provider: "xai", baseUrl, apiModelId: "grok-4.7", apiKey: "the-key", instructions: "FIXED",
  messages: [{ role: "user", content: "Hi" }], timeoutMs: 5000,
});

describe("calling an added company", () => {
  beforeEach(() => {
    web.real = false;
    web.requests = [];
  });

  it("posts to its own address with its own key, and reads text and tokens", async () => {
    web.answer = streamed({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 60 } });
    const answer = await call("https://api.example.com/v1");
    expect(answer.text).toBe("Hello there");
    expect(answer.tokens).toEqual({ inputTokens: 40, cachedInputTokens: 60, outputTokens: 20 });
    expect(web.requests).toHaveLength(1);
    expect(web.requests[0].url).toBe("https://api.example.com/v1/chat/completions");
    expect(web.requests[0].headers.get("authorization")).toBe("Bearer the-key");
    expect(web.requests[0].body).toMatchObject({ model: "grok-4.7", stream_options: { include_usage: true } });
  });

  it("counts thinking that a company only adds to its total", async () => {
    web.answer = streamed({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 620, completion_tokens_details: { reasoning_tokens: 500 } });
    expect((await call("https://api.example.com/v1")).tokens.outputTokens).toBe(520);
  });

  it("does not ask Mistral for the counts it always sends", async () => {
    web.answer = streamed({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
    await call("https://api.mistral.ai/v1");
    expect(web.requests[0].body).not.toHaveProperty("stream_options");
  });

  it("a refused key is 'rejected', a page that is no API is not a success", async () => {
    web.answer = () => Response.json({ error: { message: "bad key" } }, { status: 401 });
    await expect(call("https://api.example.com/v1")).rejects.toMatchObject({ kind: "rejected", status: 401 });
    web.answer = () => new Response("<html>Welcome</html>", { headers: { "content-type": "text/html" } });
    const answer = await call("https://api.example.com/v1").catch(() => null);
    expect(answer?.text ?? "").toBe("");
  });

  it("never reaches a private address", async () => {
    web.real = true;
    let hits = 0;
    const server = createServer((_, res) => { hits++; res.end("secret"); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      // The control: the server is up, so only the guard can stop the call.
      expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe("secret");
      hits = 0;
      for (const host of ["127.0.0.1", "localhost"]) await expect(call(`http://${host}:${port}/v1`)).rejects.toMatchObject({ kind: "provider" });
      expect(hits).toBe(0);
    } finally {
      server.close();
    }
  });
});
