<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## GitHub checks (free minutes are limited)

- Run `npm run lint`, `npm run typecheck` and `npm test` yourself before pushing. Every push to a pull request uses GitHub Actions minutes, so push finished work, not each small step.
- The browser tests in `tests/e2e` do not run on every push. When a pull request is finished, add the label `ready-to-merge` to start them, and merge only after they pass. After more commits, remove the label and add it again.
- Screenshots from the browser tests are kept only when a test fails, for 3 days.
