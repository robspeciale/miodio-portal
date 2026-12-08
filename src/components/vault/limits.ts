// The saved-login form's limits and type list, for the browser.
// src/lib/vault/sealing.ts holds the real ones, but it is server-only (it
// seals secrets), so the form cannot import it. These must stay the same:
// tests/files-rules.test.ts compares the two.
export const LIMITS_FOR_FORMS = { systemName: 120, username: 320, secret: 4096 } as const;
export const VAULT_TYPE_LIST = ["login", "api_key", "other"] as const;
