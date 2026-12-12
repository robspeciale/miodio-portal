// Test settings. Files run one at a time so the database tests, which build
// their own databases on one shared Postgres server, never trip over each other.
// "@/..." means "src/...", as in the app (tsconfig.json), so tests can load
// route files such as src/app/api/jobs/digest/route.ts directly.
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
  test: {
    fileParallelism: false,
  },
});
