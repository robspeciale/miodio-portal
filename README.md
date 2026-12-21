# MioDio Portal

The logged-in portal for MioDio clients and the MioDio team.

## Run it locally

```bash
cp .env.example .env.local   # then fill in the public Supabase values
npm install
npm run dev                  # http://localhost:3000
```

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## What's here (stage 0)

- Next.js 16 (App Router, Cache Components) with a `proxy.ts` that adds a per-request
  Content Security Policy and keeps the Supabase session fresh.
- Design system: dark (default), light and system themes, set before the page paints.
- Self-hosted brand kit fonts (Geist, Geist Mono) in public/fonts; kit logo and icons in public/brand.
- Language support with next-intl (English today; strings live in `messages/`).

Secrets never go in this repository. Server-only keys live in Vercel environment variables.
