# Team tasks

Owners and first deliverables. Trading rules live in `docs/domain.md`; working rules live in `CLAUDE.md`.

## Owners

| Area | Owner (GitHub) | Owns |
|---|---|---|
| Domain and agent | Çağıl (cagilsayan14-cell) | `packages/hyperliquid`, `packages/core` (risk gate, sizing, liquidation, paper engine rules), strategy and backtest, LLM agent, review of every PR that touches trading logic |
| Infrastructure | emreakturk03-boop | `apps/api` (NestJS), PostgreSQL schema and migrations, auth (Sign-In with Ethereum), WebSocket gateway to the UI, decision log persistence, Docker, CI, deployment |
| Interface | Emreavci1 | `apps/web` (React), design system, landing page, terminal, Assistant, Algo and Decision log screens, wallet connect UX |

## Stack

TypeScript everywhere, pnpm workspaces.
- Backend: NestJS on Node.js 22
- Frontend: React + Vite, with wagmi/viem for wallets
- Database: PostgreSQL
- Exchange: Hyperliquid. Market data from mainnet (read-only); orders only on testnet.

## Week 1

**Çağıl**
- [x] `packages/shared`: shared domain types (`Instrument`, `Market`, `MarketSnapshot`, `Candle`, `MarketDataProvider`)
- [x] `packages/hyperliquid`: read-only client (DEX list incl. HIP-3, markets with mark price, funding, OI, 24h change, candles) with tests
- [x] Run `pnpm hl:smoke` against the live API (10 perp DEXes, 588 markets, 197 HIP-3; candles for crypto and HIP-3 OK)
- [ ] WebSocket subscriptions (mark prices, candles) in `packages/hyperliquid`
- [ ] Testnet setup: fund a test address so the faucet works

**Infrastructure**
- [ ] `apps/api`: NestJS app inside this workspace, `GET /health`
- [ ] `docker-compose.yml`: api + postgres, one command to start
- [ ] Market endpoints backed by `@glance/hyperliquid` (see "Backend integration" below)
- [ ] GitHub Actions: `pnpm install`, `pnpm typecheck`, `pnpm test` on every PR

**Interface**
- [ ] `apps/web`: React + Vite app inside this workspace
- [ ] Design system: colours, type, spacing, base components, light/dark
- [ ] Landing page and terminal layout (chart, order panel with leverage, positions) against mock data shaped like `@glance/shared` types

## Week 2 (draft)

- Çağıl: `packages/core` risk gate, sizing and liquidation with the worked example from `domain.md` as tests; first testnet order through an agent wallet
- Infrastructure: DB schema (users, plans, proposals, orders, positions, ledger), SIWE login, WebSocket fan-out of live prices
- Interface: terminal on live data via the API, wallet connect flow, Assistant proposal card

## Backend integration

`@glance/hyperliquid` is a workspace package. In `apps/api/package.json` add `"@glance/hyperliquid": "workspace:*"` and `"@glance/shared": "workspace:*"`, then:

```ts
import { HyperliquidInfoClient, startTimeFor } from "@glance/hyperliquid";
import type { Market, Candle } from "@glance/shared";

const hl = new HyperliquidInfoClient({ network: "mainnet" });

const markets: Market[] = await hl.getAllMarkets();          // crypto + HIP-3, one call per DEX
const candles: Candle[] = await hl.getCandles("BTC", "1h", startTimeFor("1h", 200));
const hip3: Candle[] = await hl.getCandles("xyz:NVDA", "1h", startTimeFor("1h", 200));
```

Rules for the API layer:
- **Poll once, serve many.** One background job refreshes `getAllMarkets()` every ~15 s and keeps the result in memory. HTTP and WebSocket clients read that cache; they never trigger a Hyperliquid call each. Cache candles per (coin, interval) for about a minute.
- Suggested endpoints: `GET /markets`, `GET /markets/:coin`, `GET /candles?coin=BTC&interval=1h&limit=200`. Responses use the `@glance/shared` types as they are.
- Prices, sizes and money are decimal strings. Do not convert them to `number` in the API.
- On a Hyperliquid error, serve the last good cache with its timestamp and log the error; three consecutive failures should be visible in `/health`.

## How to work

1. `git pull`, then `git checkout -b <name>/<topic>`.
2. `pnpm install`, then `pnpm test` before every commit.
3. Push the branch, open a Pull Request into `main`, ask one teammate to review. Trading logic: Çağıl reviews.
