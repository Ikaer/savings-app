# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Personal finance tracker (single-user) built with **Next.js 15 (Pages Router, React 18)** + TypeScript. Tracks French savings/investment accounts (PEA, Compte Courant, PEL, Livret A, Assurance-Vie, Intéressement), computes valuations and XIRR, and snapshots historical wealth. There is **no database** — all state is JSON files on disk.

## Commands

```bash
npm run dev          # concurrently runs `next dev` + CSS module type watcher
npm run build        # prebuild regenerates CSS types, then `next build`
npm run start        # production server (after build)
npm run lint         # next lint (eslint-config-next)
npm run css:types    # one-shot regen of *.module.css.d.ts typings

npm test             # unit tests (node:test through tsx), offline, on fictional data in a temp directory
npm run verify       # lint, tests, build, then types (the build refreshes .next/types, which `next dev` leaves failing): run it before pushing

npm run check:prices      # live probe of the price provider (control ticker + real ledger tickers)
npm run check:fail-closed # offline: asserts the valuation paths raise on missing/zero prices
```

Tests live in `tests/`. `./setup` must stay the first import of each file: it points `DATA_PATH` at a
throwaway directory before `lib/savings.ts` captures it. Use made-up amounts only, and work expected
values out by hand. A test marked `todo` documents a calculation rule the owner has not settled yet: it
fails without breaking the run.

The two `check:*` scripts in `scripts/check-prices.ts` run against the data in `DATA_PATH`: `check:prices` hits the network and distinguishes
an upstream outage (the control ticker fails too) from a ticker-format bug (only `EPA:*` fails);
`check:fail-closed` stubs the provider and is safe to run offline.

Docker: `docker-compose up -d` (standalone build; mounts external `DATA_PATH`/`LOGS_PATH` volumes).

## CSS Modules workflow (important, easy to break)

Styling uses CSS Modules with **`typed-css-modules` (tcm)** generating a `.module.css.d.ts` next to each `.module.css`. The dev script watches and regenerates these automatically; if you edit a `.module.css` outside `npm run dev`, run `npm run css:types` or TypeScript will error on stale/missing class names.

Conventions (see `.github/agents/css cleaner.agent.md`):
- Use **camelCase** selectors in `.module.css` files (`rootCard`, not `root-card`) so they map cleanly to the generated typings.
- Components should **import class names from the generated module typings**, not hardcode strings.
- Global colors are CSS custom properties in `src/styles/globals.css`; component-specific colors live in that component's module. Reuse the global variables rather than hardcoding hex values.

## Architecture

### Storage layer (`src/lib/`)
- `data.ts` — low-level `readJsonFile` / `writeJsonFile` / `ensureDirectoryExists`, plus file logging. A missing file reads as the default, an unreadable one throws, so that a corrupted ledger is never overwritten by the next write. All persistence routes through here.
- `savings.ts` — **the core domain module** (~900 lines). Owns the on-disk layout under `DATA_PATH`, all read/write helpers, valuation logic, XIRR, and historical snapshotting. Most business logic changes happen here.
- `xirr.ts` — `solveXirr`, the only XIRR solver (shared with the client). Returns `null` when the rate is not computable; never turn that into 0, which is a real flat return.
- `validation.ts` — checks on what the write routes accept.
- `finance.ts` — `PriceProvider` abstraction with a Yahoo Finance implementation (`yahoo-finance2`). `fetchCurrentPrices(tickers)` fetches in parallel and silently drops failures. `normalizeTicker` maps `EPA.XXX`/`EPA:XXX` → `XXX.PA` (Euronext Paris).

### On-disk data layout (relative to `DATA_PATH`, default `/app/data`)
```
accounts.json                       # all SavingsAccount records (one is isDefault)
transactions/<accountId>.json       # PEA buy/sell/dividend/fee transactions
balances/<accountId>.json           # balance snapshots (CompteCourant, PEL, LivretA, AssuranceVie)
deposits/<accountId>.json           # Intéressement deposits
annual-values/<accountId>.json      # year-end values (used for current-year XIRR)
historical/assets/<isin|ticker>.json
historical/accounts/<account-name>.json
historical/general/wealth.json      # net-worth time series
config/automated-tasks-history.json # last 100 cron executions
```

### Account-type polymorphism (the central design)
`AccountType` is a discriminated union. Each account carries an optional typed `config` (`PEAConfig`, `PELConfig`, etc.). Valuation is dispatched in `getAccountValuation()` (`savings.ts`) to a per-type `valuateXxx` function:
- **PEA** — live market prices × positions derived from transactions; real gain/loss.
- **CompteCourant** — latest balance snapshot, no gain.
- **PEL / LivretA** — project the latest balance forward by a fractional-year rate counted from Jan 1 of its year (interest is credited on Dec 31, so a mid-year balance excludes it, while one dated Dec 31 is taken to include it and accrues from the next day; assumes no deposits during the year) (PEL applies a tax regime based on opening date/age; LivretA is tax-free). Marked `isEstimated`.
- **AssuranceVie** — latest balance projected at `last_annual_yield` (linear, like PEL/LivretA), plus the monthly premiums paid since. `totalContributed` is reconstructed from `opening_date` + `monthly_contribution` (there is no ledger for this type), so the contributed/gain split is an estimate. Marked `isEstimated`.
- **Intéressement** — sum of per-deposit current values.

When adding an account type: extend the union + `ACCOUNT_TYPE_LABELS` + a `*Config` interface in `src/models/savings/index.ts`, add a `valuateXxx` and a `switch` case in `savings.ts`, and (if it uses balances) add it to `BALANCE_SUPPORTED_TYPES` in `src/pages/savings.tsx`.

Positions are recomputed from the transaction log each time (`calculateAccountPositions`) — there is no stored position state. Note the weighted-average cost basis and proportional sell logic are intentionally simplified (see comments in `calculateAccountPositions`).

### API layer (`src/pages/api/`)
Standard Next.js Pages API routes, thin wrappers over `lib/savings.ts`. REST-ish: `savings/accounts`, `savings/transactions/[accountId]`, `savings/balances/[accountId]`, `savings/deposits/[accountId]`, `savings/annual/[accountId]`, `savings/net-worth`, `savings/historical/...`.

- `net-worth` and `summary/[accountId]` fetch live prices through `fetchPricesOrThrow()` in `lib/savings.ts`, which **throws `MissingPricesError` if any ticker price is missing** (fail-closed so totals are never silently wrong; the summary route maps it to a 503). Never call `fetchCurrentPrices` directly from a valuation path — `calculateAccountPositions` drops unpriced holdings, so a partial fetch reports a PEA as worth its cash balance alone with `isEstimated: false`.
- `actions/perform-automated-tasks` is the **cron endpoint**: POST-only, gated by `Authorization: Bearer ${CRON_SECRET}`. Runs the three historical-snapshot tasks in parallel and appends an execution record (capped at 100). `actions/get-tasks-history` reads it back.

### MCP server (`mcp/`)
A **read-only** MCP server exposing the tracker to LLM clients. Tools are registered per domain under `mcp/tools/` and assembled by `mcp/create-server.ts`, which two transports share: stdio (`npm run mcp`, registered in `.mcp.json`) and Streamable HTTP (`POST /api/savings/mcp`, stateless, used by remote clients against the NAS). See `mcp/README.md` for the catalog.

Two constraints that are easy to break:
- `mcp/bootstrap.ts` **must stay the first import** in `mcp/server.ts`, and must never be imported from the HTTP route (Next loads env itself, and the console redirect would swallow app logs). It redirects `console.log` to stderr (`lib/data.ts` logs every file read, which would corrupt the stdio JSON-RPC stream) and loads `.env.local` before `lib/savings.ts` captures `DATA_PATH` into module-level consts.
- Keep it read-only. Writes are deliberately excluded — positions and cost basis are recomputed from the transaction ledger on every read, so a bad insert corrupts every downstream valuation.

### Frontend (`src/pages/`, `src/components/`, `src/hooks/`)
- Routing: `/` redirects to `/savings`; `/savings` (`savings.tsx`) is the dashboard with the net-worth banner + per-account cards; `/savings/default` resolves the default account and redirects to `/savings/[accountId]`; `/savings/[accountId]` is the detail view.
- `components/shared/` — generic UI (Button, Card, Modal, Tabs, sortable table), each re-exported via barrel `index.ts`.
- `components/savings/account-details/` — the detail view, with pure data helpers under `helpers/` (xirr, annualOverview, sorting, clipboard).
- `hooks/savings/` — data-fetching and form-editor hooks (`useSavingsAccountData`, `useAccountHistory`, `useAssetHistory`, editor hooks).
- Models are centralized in `src/models/` (`models/savings`, `models/shared`) and imported via the `@/` path alias. Always import types from there rather than redefining.

### Path aliases (`tsconfig.json`)
`@/*` → `src/*` (also `@/components/*`, `@/lib/*`). Use these, not deep relative paths.

## Environment variables
- `DATA_PATH` — JSON storage root (default `/app/data`).
- `LOGS_PATH` — app log dir (default `/app/logs`).
- `CRON_SECRET` — bearer token required by the automated-tasks endpoint.
- `MCP_SECRET` — optional; when set, `POST /api/savings/mcp` requires `Authorization: Bearer <secret>`.

The defaults are Docker container paths. For local dev these are overridden in `.env.local` to Windows dirs under `E:\Workspace\local\SavingsTracker\`. (`.env.local` also sets a `CONFIG_PATH`, but the code currently derives the config dir as `DATA_PATH/config` and does not read `CONFIG_PATH`.)
