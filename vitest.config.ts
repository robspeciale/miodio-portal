// Test settings. Files run one at a time so the database tests, which build
// their own databases on one shared Postgres server, never trip over each other.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
