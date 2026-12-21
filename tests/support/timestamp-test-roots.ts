// Test helper adapted from SignuDoc (MIT, Copyright (c) 2026 Nyllon Software) via miodio-sign.
// Tests only, and never imported by the app: makes timestamp-token.ts trust
// these PEM roots instead of Node's list. The app ignores this when
// NODE_ENV is "production".

const TEST_ROOTS = Symbol.for("miodio-sign.timestampTestRoots");

/** Trust these PEM roots for time-stamp tokens. Null puts Node's list back. */
export function setTimestampRootsForTests(roots: string[] | null) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Test roots cannot be set in production.");
  }

  (globalThis as Record<symbol, unknown>)[TEST_ROOTS] = roots ?? undefined;
}
