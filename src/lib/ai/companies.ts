// The well-known AI companies offered by "Add a provider" (Team > AI >
// Providers), and the checks on what a superadmin types there. No
// server-only import: the form uses the list too.
//
// Every company added this way speaks OpenAI's request format ("chat
// completions"), which most AI companies accept. The three built-in ones
// (Anthropic, OpenAI, Google) have their own packages and are not listed.

export type CompanyPreset = {
  slug: string;       // the fixed id in the database (llm_companies.provider)
  name: string;
  baseUrl: string;    // where its API answers
  keysUrl: string;    // where its API keys are made and listed
  pricesUrl: string;  // where it lists its models and prices
  modelExample: string;
};

// Addresses read from each company's own documentation on 2026-12-27.
export const COMPANY_PRESETS: readonly CompanyPreset[] = [
  {
    slug: "xai", name: "xAI (Grok)", baseUrl: "https://api.grok.com/v1",
    keysUrl: "https://console.x.ai/team/default/api-keys",
    pricesUrl: "https://docs.grok.com/developers/models", modelExample: "grok-4.7",
  },
  {
    slug: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1",
    keysUrl: "https://console.mistral.ai/home?profile_dialog=api-keys",
    pricesUrl: "https://docs.mistral.ai/inference/pricing", modelExample: "mistral-large-4-0",
  },
  {
    slug: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com",
    keysUrl: "https://platform.deepseek.com/api_keys",
    pricesUrl: "https://api-docs.deepseek.com/quick_start/pricing/", modelExample: "deepseek-v4-pro",
  },
  {
    slug: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1",
    keysUrl: "https://console.groq.com/keys",
    pricesUrl: "https://console.groq.com/docs/models", modelExample: "openai/gpt-oss-120b",
  },
  {
    slug: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1",
    keysUrl: "https://openrouter.ai/keys",
    pricesUrl: "https://openrouter.ai/models", modelExample: "openai/gpt-5.2",
  },
];

// The id of a company typed in by hand: "Acme AI!" -> "custom-acme-ai".
// The "custom-" start keeps it apart from the built-in and listed ones.
// Null when the name has no letter or digit to work with.
export function customSlug(name: string): string | null {
  const plain = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return plain ? `custom-${plain}`.replace(/-+$/, "") : null;
}

// Reads a typed web address. Only plain https addresses of a public site
// pass: no user name, no bare number address, no name that only exists
// inside a network. This catches mistakes early; the real protection is in
// providers.ts, which also checks where the name leads when it connects.
function publicHttps(text: string): URL | null {
  const clean = text.trim();
  if (clean.length > 300 || /\s/.test(clean) || !URL.canParse(clean)) return null;
  const url = new URL(clean);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (!/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(host)) return null;      // needs a dot and a real ending
  if (/(^|\.)(localhost|local|internal|lan|home|test|invalid)$/.test(host)) return null;
  return url;
}

// The API address. People often copy the full address of a call, so a last
// "/chat/completions" and slashes at the end are taken off.
export function checkBaseUrl(text: string): string | null {
  const url = publicHttps(text);
  if (!url || url.search || url.hash) return null;
  return url.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
}

// The address of the page with the API keys. "@" is refused, as in the database.
export function checkKeysUrl(text: string): string | null {
  const url = publicHttps(text);
  return url && !url.href.includes("@") ? url.href : null;
}

// A model's id as the company writes it: "grok-4.7", "openai/gpt-oss-120b".
export const isApiModelId = (text: string) => /^[A-Za-z0-9@~][A-Za-z0-9@~._:/-]{1,119}$/.test(text);

// True when a text looks like an API key instead of a model's id. A key
// pasted in the wrong box would be stored and logged in plain text, because
// a model's id is no secret. Keys start with a known beginning and go on for
// long ("sk-...", "xai-..."), or hold one long run of letters and digits;
// the ids of models are short words with dashes, dots or slashes.
export const looksLikeApiKey = (text: string) =>
  /^(sk|xai|gsk|key|pplx|hf|r8)[-_][A-Za-z0-9_-]{30,}$/.test(text) || /[A-Za-z0-9]{32,}/.test(text);
