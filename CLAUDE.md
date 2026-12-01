# GLANCE

GLANCE is a two-mode AI-assisted trading agent, built as a TED University CMPE 491/492 senior design project.
Live demo: https://cagilsayan14-cell.github.io/Glance/ (GitHub Pages, served from the repo root).

## Working agreements

- Talk to the user in Turkish. Write code, identifiers, comments, commit messages and docs in English.
- This repo contains only GLANCE's own code. Do not copy code from other projects, and never mention earlier projects or hackathons in code, docs or commits.
- Never put API keys, secrets or private keys in code, commits, logs or chat. Keys live only in a local `.env` (git-ignored). Use `.env.example` with empty values.
- No randomness in trading behaviour. `Math.random` must not decide signals, prices, fills or P&L. Sample data is allowed only as a clearly labelled fallback when the exchange is unreachable.
- Prefer small, reviewed commits. Run tests before every commit.

## Product

**Core rule: the model suggests, the code decides.** The LLM (Anthropic Claude) only returns a proposal as JSON that matches a schema. A deterministic risk gate decides whether it becomes an order.

Two modes share the same risk gate and decision log:
- **Assistant (semi-automatic):** the agent reads market data, proposes a trade with its reasons, and the order is sent only after the user approves (the user can adjust R:R or cancel).
- **Algo (fully automatic):** the user picks a risk profile (High / Medium / Low) or Manual, presses Start, and the system trades within those rules. Profiles are starting templates; every value stays user-editable.

The user's plan is the only input and is built from selections, not free text: pairs, horizon (short-term / swing / long-term), min R:R, risk per trade, max total open risk, max open positions.

### Risk gate (deterministic, in `packages/core`)

An order is rejected, and the reason logged, unless all of these hold:
- A stop is set.
- R:R, recomputed from the order's own prices and size, is at least the plan's minimum.
- Risk = qty × |expected fill − stop| is within the plan's per-trade limit, and total open risk stays within its limit.
- Open positions stay below the plan's maximum.
- Leveraged positions: the liquidation price lies beyond the stop.

Sizing: `qty = riskAmount / |expectedFill − stop|`, where `expectedFill = entry × (1 ± slippage)`. Leverage only sets the margin posted; it never increases risk.

Checks are re-run at approval and at send time, never trusted from an earlier step. There is no daily loss or profit limit; each setup is judged on its own risk and reward.

Circuit breaker: the agent halts after 3 consecutive exchange API errors or if the decision log chain fails verification.

### Decision log (`packages/ledger`)

Every proposal, rejection, approval, fill and close is an entry. Each entry's SHA-256 hash covers all its fields (including reasons and checks) plus the previous entry's hash. Verification walks the chain from genesis. Optionally, the head hash is anchored on Avalanche C-Chain.

## Markets and execution

- **Primary market: crypto via OKX.** Market data comes from the OKX public API (no key needed): tickers, candles, perpetual swap (SWAP) funding, open interest, long/short account ratio.
- **Leverage is paper-only.** Turkish SPK rules do not let licensed platforms (OKX TR) offer leverage, and foreign platforms may not serve Turkish residents. So long/short leveraged trading runs in GLANCE's own paper futures engine:
  - It is marked to real OKX prices.
  - It uses isolated margin, liquidation price, real 8h funding, fees and slippage.
- **Real orders (optional, later):** OKX TR, spot long only, withdrawal-disabled API keys only, paper account by default.
- **Market-agnostic core:** instruments are modelled abstractly (symbol, asset class, tick size, trading hours, max leverage). Exchange access sits behind an adapter interface. A second adapter for gold / silver / FX (e.g. OANDA practice API) is a later stage. Crypto-only data screens (long/short, liquidations, funding) hide for markets that lack that data.
- **Liquidation heatmap:** real data needs a paid feed (Coinglass-like). Until then it is an estimate and must be labelled as such. Never claim it drives a decision unless the decision code actually uses it.

## Target architecture

Monorepo with pnpm workspaces:

```
apps/
  api/      Node.js + TypeScript + Fastify. REST + WebSocket. Agent, modes, jobs (scan loop, position tracking)
  web/      React + Vite + TypeScript. Assistant, Algo terminal, Market data, Decision log
packages/
  core/     Pure logic: instruments, risk gate, sizing, R:R, paper futures engine, strategy signals (Vitest, high coverage)
  okx/      OKX adapter: public market data, paper/live order routing
  ledger/   Hash-chained decision log + optional Avalanche anchoring
db/         PostgreSQL schema and migrations (plans, orders, positions, ledger)
docker-compose.yml   api + web + db
```

`packages/core` has no network or LLM dependencies, so the risk gate and backtests can be tested in isolation.

## Current state of this repo

- The repo root holds the static demo (plain HTML/CSS/JS, TradingView Lightweight Charts in `vendor/`), published by GitHub Pages. Keep it working until `apps/web` replaces it.
- `docs/` holds the submitted Analysis Report (D4). Do not edit it.
- In the demo, proposals come from deterministic rules, not an LLM. Say so honestly wherever the UI describes the agent.

## Roadmap

1. Monorepo skeleton, Docker, DB schema, `packages/core` (instruments, risk gate, sizing) with tests.
2. OKX adapter (public data), paper futures engine on real prices, decision log.
3. Claude proposal provider (JSON schema) wired into the risk gate; Assistant mode end to end.
4. Defined Algo strategy (no randomness), profile engine, backtest on historical OKX candles.
5. React UI over REST/WebSocket, keeping the demo's design.
6. Optional: OKX TR spot live orders, Avalanche anchoring, second market adapter.
