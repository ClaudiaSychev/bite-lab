# CLAUDE.md

# Recipe Lab
Recipe development app: users draft recipes, save versions, publish.

# Layout
/web: React + TS (Vite), React Router, Tailwind
/api: Express + Prisma (SQLite dev)
# Commands
Run each command separately (one per line), not joined with `|`.

web (from /web):
- `npm test` — Vitest, single run
- `npx playwright test` — e2e
- `npm run dev` — dev server; keeps running

api (from /api):
- `npx prisma migrate dev` — apply migrations; only needed after schema changes
- `npm test` — Vitest + Supertest, single run
- `npm run dev` — API on port 3001; keeps running

Tests: web uses Vitest (`src/**/*.test.tsx`) and Playwright (`e2e/`); api uses Vitest + Supertest (`src/**/*.test.ts`). In dev, `web` proxies `/api` to the api on port 3001.

# Rules
TypeScript strict; no any.
Every new feature ships with tests; run them before saying you're done.
Versions are immutable snapshots; never update a RecipeVersion row.
Ask before adding a new dependency.
Always run tests with npm test (single run); never start watch mode or the dev servers.

## TypeScript / lint notes

- The frontend uses TypeScript ~7 with `tsconfig.json` project references (`tsconfig.app.json` for `src/`, `tsconfig.node.json` for `vite.config.ts`). It uses bundler module resolution and `noEmit`, so Vite handles the bundling.
- `tsconfig.app.json` enables `verbatimModuleSyntax` (use `import type` for type-only imports), `erasableSyntaxOnly` (no `enum`, `namespace`, or constructor parameter properties), and `noUnusedLocals`/`noUnusedParameters`. Code that breaks these rules fails `npm run build`.
- oxlint enforces `react/rules-of-hooks` (error) and `react/only-export-components` (warn, which matters for Fast Refresh).
