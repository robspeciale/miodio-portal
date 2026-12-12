import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The liquid glass kit is copied verbatim from github.com/bilalgursen/liquid-glass
    // (MIT), the same copy the website uses, so we don't restyle or re-lint it.
    "src/components/liquid-glass/**",
  ]),
]);

export default eslintConfig;
