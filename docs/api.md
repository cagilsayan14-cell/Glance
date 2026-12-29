# GLANCE API

REST + WebSocket backend in `apps/api`. Request and response types are in `packages/shared` (`@glance/shared`). Money, prices and sizes are decimal strings; times are Unix milliseconds.

Orders are **paper only**: the built-in futures engine fills them at live Hyperliquid mainnet prices.

## Run it locally

Needs Node.js 22+ and pnpm. No Docker, no keys.

```bash
pnpm install
pnpm api:db      # terminal 1: local PostgreSQL on port 5433, data in .data/pg
pnpm api:dev     # terminal 2: API on http://localhost:3001, restarts on changes
pnpm api:smoke   # terminal 3: full check with a throwaway wallet and live prices
```

Migrations in `db/migrations` run at start. To change settings, copy `.env.example` to `.env`. With Docker, `docker compose up --build` starts the API and PostgreSQL together.

## Sign in (Sign-In with Ethereum)

1. `POST /auth/nonce` → `{ nonce }` (valid 10 minutes, once)
2. The wallet signs a SIWE message with that nonce. `domain` and `uri` must be one of `WEB_ORIGINS` (viem: `createSiweMessage`).
3. `POST /auth/verify` `{ message, signature }` → `{ token, address, expiresAt }` (valid 7 days)
4. Send `Authorization: Bearer <token>` with every other request.

A new user starts with a 10,000 USDC paper balance.

## Endpoints

| Method and path | Auth | What |
|---|---|---|
| `GET /health` | – | Database and exchange state. 503 only if the database is down |
| `GET /markets`, `GET /markets/:coin` | – | `Market[]`, `Market`. HIP-3 coins look like `xyz:NVDA` |
| `GET /candles?coin=BTC&interval=1h&limit=200` | – | `Candle[]`, at most 300 |
| `GET /auth/me`, `POST /auth/logout` | ✓ | |
| `GET /account` | ✓ | `Account` |
| `POST /account/reset` `{ balance }` | ✓ | New paper balance; only without open positions |
| `GET /plans`, `PUT /plans/:scope` | ✓ | `Plan[]`, `Plan`. Scopes: `assistant`, `high`, `medium`, `low`, `manual`. Send all settings |
| `POST /assistant/proposals` `{ coin }` | ✓ | `Proposal` or `NoTrade`. With Claude this can take 30 s or more: show progress |
| `GET /assistant/proposals` | ✓ | Last 50 |
| `PATCH /assistant/proposals/:id` `{ rr?, leverage? }` | ✓ | Rebuild at the current price. `{}` just refreshes it: rule-based targets keep their R:R, Claude's target stays, so it can become `blocked`; then send `rr` |
| `POST /assistant/proposals/:id/approve` | ✓ | `Position` |
| `POST /assistant/proposals/:id/cancel` | ✓ | `Proposal` |
| `GET /algo`, `POST /algo/start` `{ profile }`, `POST /algo/stop` | ✓ | `AlgoState`. Runs on the server with that profile's saved plan |
| `GET /positions?status=open\|closed&limit=100` | ✓ | `Position[]` |
| `POST /positions/:id/close` | ✓ | Close at the current price |
| `GET /ledger?limit=50&before=<seq>` | ✓ | `LedgerEntry[]`, newest first |
| `GET /ledger/verify` | ✓ | `LedgerVerification` |

Errors are `{ code, message }`. Codes the UI should handle:

| Code | Meaning |
|---|---|
| `price_moved` | The price passed the approved entry (0.05%). `PATCH` with `{}` and ask for approval again |
| `risk_gate_rejected` | Limits changed since the proposal; `checks` shows which. `PATCH` or cancel |
| `position_exists` | One position per market |
| `not_pending` | Already approved, cancelled or expired (5 minutes) |
| `chain_broken` | The decision log failed verification; trading is halted |
| `agent_unavailable`, `market_data_unavailable`, `stale_price` | Try again shortly |

`Proposal.source` is `claude` or `rules`. Show `rules` as rule-based, never as AI.

## WebSocket `/ws`

Server messages are `WsServerMessage`. Everyone gets `prices`: all markets on connect, then only the changed ones. After `{ "type": "auth", "token": "…" }` the client also gets `positions` (every 2 s and on change), `algo` and `ledger`. Close code 4401 means sign in again. Reconnect with a delay when the connection drops.

## How it works

- **Market data:** one poller serves everyone. The main DEX refreshes every 5 s, HIP-3 DEXes with open positions every 15 s, the others every 2 minutes. All calls share one budget below Hyperliquid's limit of 1200 weight per minute per IP, and candles only use what price polling leaves. The first scan of a 20-market profile, also after a restart, takes one to two minutes while candles load; stops are watched from the first seconds.
- **Trading:** `trading.service.ts` is the only code that changes balances and positions. Each change locks the account row, verifies the decision log, runs the risk gate on current values, then saves the position and the log entry in one transaction.
- **Loops:** exits every second, funding every 30 s, algo scans at the profile's pace. State is in PostgreSQL, so after a restart algos and positions continue by themselves. If two instances overlap during a deploy, only one runs the loops; after a crash the next one takes over within about 15 seconds.
- **Circuit breaker:** 3 failed exchange polls in a row, or a broken decision log, halt the algo until the user starts it again. Stops and targets keep working as soon as prices return.
- **Downtime:** stops are checked against current prices only. If the server was down while a stop was touched, the position closes at the first price after the restart if that is still past the stop.

## Rules that need Çağıl's review

`docs/domain.md` does not settle these. The code picks the most careful reading; please confirm or change them there first.

1. **Sizing includes fees.** §4 sizes to exactly R, but §5 rule 3 wants risk *plus fees* within R, so the §4 formula alone fails the gate on every order. Size is `R / (stop distance + entry and exit fee per unit)`. For the BTC example that is about 4% smaller.
2. **Exit slippage is not part of R.** A stop hit costs slightly more than R (about 0.05% of notional).
3. **Fills:** entries are limit orders at the expected fill. Stops fill at the mark price with slippage, so a gap costs more than R. Targets fill at the target. Liquidation loses the whole margin.
4. **Default leverage** is the lower of the plan's and the market's maximum. Plans start at 5x.
5. **One position per market**, shared by Assistant and Algo, because the exchange nets positions.
6. **Algo strategy, profile values and rule-based proposals** are the demo's rules, unchanged. They are not backtested.
7. **HIP-3 taker fee** is set to 0.09% (twice the main DEX). Check it against the fee schedule.
8. **After exchange errors the algo stays halted** until the user restarts it. That is the literal rule; an automatic resume may suit an always-on server better.

## Not built yet

- **Testnet orders.** They need a funded testnet address (open in `docs/tasks.md`) and a team decision on keys: `CLAUDE.md` says the agent key lives only in `.env`; the newer proposal is browser signing for Assistant and an encrypted server key for Algo. `HL_EXEC_NETWORK` accepts only `testnet`.
- **Hyperliquid WebSocket prices** (in `docs/tasks.md`), which would replace the 5 s polling.
- **Backtest** and **Avalanche anchoring**.
