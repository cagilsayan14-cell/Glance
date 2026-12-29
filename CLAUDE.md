# GLANCE

GLANCE is a two-mode AI-assisted trading agent, built as a TED University CMPE 491/492 senior design project.
Live demo: https://cagilsayan14-cell.github.io/Glance/ (GitHub Pages, served from the repo root).

**Read `docs/domain.md` before touching prices, orders, positions, leverage or risk.** It defines every formula GLANCE uses.

## Team and ownership

| Area | Owner | Scope |
|---|---|---|
| Domain and agent | Çağıl (cagilsayan14-cell) | Hyperliquid adapter, risk gate and sizing, paper engine rules, strategy and backtest, LLM agent (prompt, JSON schema) |
| Infrastructure | emreakturk03-boop | Project skeleton, API, database, auth, WebSocket streaming to the UI, decision log (hash chain), persistence of orders and positions, Docker, deployment |
| Interface | Emreavci1 | Design system, landing page, all screens |

- Any PR that touches trading logic (prices, sizing, risk, orders, positions, strategy, agent output) needs Çağıl's review.
- If a task needs a trading rule that `docs/domain.md` does not define, stop and ask; do not invent one.
- Current tasks and first deliverables: `docs/tasks.md`.

## Git workflow

- `main` always runs. No direct pushes to `main`; every change goes through a Pull Request reviewed by another teammate.
- Branches are named `<name>/<topic>`, e.g. `cagil/hyperliquid-adapter`, `emre/landing-page`.
- Merge into `main` every 2–3 days at most, and pull `main` into your branch daily.
- Shared types and the API contract live on `main` first; build against them, not against another branch.

## Working agreements

- Talk to the user in Turkish. Write code, identifiers, comments, commit messages and docs in English.
- This repo contains only GLANCE's own code. Do not copy code from other projects, and never mention earlier projects or hackathons in code, docs or commits.
- Never put API keys, secrets or private keys in code, commits, logs or chat. Keys live only in a local `.env` (git-ignored). Use `.env.example` with empty values. The main wallet's private key never enters the project at all (see Execution).
- No randomness in trading behaviour. `Math.random` must not decide signals, prices, fills or P&L. Sample data is allowed only as a clearly labelled fallback when the exchange is unreachable.
- Use exact decimal arithmetic for money, size and price (no binary floating point in risk, sizing or P&L code).
- Prefer small, reviewed commits. Run tests before every commit.

## Product

**Core rule: the model suggests, the code decides.** The LLM (Anthropic Claude) only returns a proposal as JSON that matches a schema. A deterministic risk gate decides whether it becomes an order.

Two modes share the same risk gate and decision log:
- **Assistant (semi-automatic):** the agent reads market data, proposes a trade with its reasons, and the order is sent only after the user approves (the user can adjust R:R or cancel).
- **Algo (fully automatic):** the user picks a risk profile (High / Medium / Low) or Manual, presses Start, and the system trades within those rules. Profiles are starting templates; every value stays user-editable.

The user's plan is the only input and is built from selections, not free text: pairs, horizon (short-term / swing / long-term), min R:R, risk per trade, max total open risk, max open positions, max leverage.

### Risk gate (deterministic, in `packages/core`)

The full rule list and worked examples are in `docs/domain.md` §4–5. In short, an order is rejected, and the reason logged, unless:
- a stop is set on the losing side of the expected fill;
- R:R recomputed from the order's own prices meets the plan's minimum;
- per-trade risk (including estimated fees) and total open risk are within the plan's limits;
- open positions and leverage are within the plan's and the instrument's limits;
- the liquidation price lies beyond the stop, with a buffer;
- the initial margin fits the available balance.

Sizing: `size = riskAmount / |expectedFill − stop|`. Leverage only sets the margin locked; it never increases risk. Checks run on values already rounded to the instrument's rules, and run again at approval and at send time. There is no daily loss or profit limit; each setup is judged on its own risk and reward.

Circuit breaker: the agent halts after 3 consecutive exchange API errors or if the decision log chain fails verification.

### Decision log (`packages/ledger`)

Every proposal, rejection, approval, fill, funding payment and close is an entry. Each entry's SHA-256 hash covers all its fields (including reasons and checks) plus the previous entry's hash. Verification walks the chain from genesis. Optionally, the head hash is anchored on Avalanche C-Chain.

## Markets and execution

- **Venue: Hyperliquid.** Market data (instruments, candles, mark price, funding, open interest) comes from the **mainnet** public info API, no key needed. Orders go to **testnet**: fake money, real matching engine, real leverage, liquidation and funding rules.
- **Assets:** crypto perps, plus HIP-3 perps for stocks, indices and metals where available. Everything trades 24/7. Instrument rules (max leverage, size decimals, tick rules) are read from the exchange, never hard-coded.
- **Agent wallet:** the server signs with a Hyperliquid agent (API) wallet that can trade but cannot withdraw. Its key lives only in `.env`. The user's main wallet key is never stored, logged or requested by the app.
- **Funding is hourly** on Hyperliquid.
- **Fallback:** a built-in paper futures engine with the same rules, marked to real mainnet prices, used when testnet is unavailable or a market is missing there.
- **Real money is out of scope.** Leveraged trading for Turkish residents is not offered by SPK-licensed platforms, and the legal status of decentralised venues is unclear, so GLANCE never sends mainnet orders.
- **Market-agnostic core:** instruments are modelled abstractly; exchange access sits behind `MarketDataProvider` and `ExecutionVenue` interfaces. OKX (public data) or an FX adapter can be added later as further implementations.
- **Liquidation heatmap / long-short ratios:** label the source. Anything estimated must say so, and must not be described as driving a decision unless the decision code uses it.

## Target architecture

Stack: TypeScript everywhere with pnpm workspaces. NestJS API, React + Vite web app (wagmi/viem for wallets), PostgreSQL. Module split:

```
apps/
  api/          REST + WebSocket. Agent, modes, jobs (scan loop, position tracking)
  web/          Assistant, Algo terminal, Market data, Decision log
packages/
  core/         Pure logic: instruments, risk gate, sizing, liquidation, paper engine, strategy signals (no network, high test coverage)
  shared/       Shared domain types (the contract between data layer, API and UI)
  hyperliquid/  Hyperliquid adapter: mainnet market data (done: read-only info client), testnet execution, agent-wallet signing
  ledger/       Hash-chained decision log + optional Avalanche anchoring
db/             PostgreSQL schema and migrations (plans, orders, positions, ledger)
docker-compose.yml   api + web + db
```

`packages/core` has no network or LLM dependencies, so the risk gate and backtests can be tested in isolation.

## Current state of this repo

- `packages/shared`, `packages/hyperliquid`, `packages/core`, `packages/ledger` and `apps/api` exist; run `pnpm install && pnpm test` from the root. `pnpm hl:smoke` checks the live Hyperliquid API.
- The API (`docs/api.md`) runs Assistant and Algo on the paper engine with live prices. Testnet orders are not built yet; open trading questions are listed in `docs/api.md`.
- In `apps/api`, constructor parameters need an explicit `@Inject(...)`: the build does not emit decorator metadata.
- The repo root also holds the static demo (plain HTML/CSS/JS, TradingView Lightweight Charts in `vendor/`), published by GitHub Pages. Keep it working until `apps/web` replaces it.
- `docs/GLANCE_Analysis_Report_v1.1.pdf` is the submitted Analysis Report. Do not edit it.
- `docs/domain.md` is the domain reference, owned by Çağıl.
- In the demo, proposals come from deterministic rules, not an LLM. Say so honestly wherever the UI describes the agent.

## Roadmap

1. Skeleton: monorepo, Docker, DB schema, shared types / API contract, `packages/core` (instruments, risk gate, sizing, liquidation) with tests.
2. Hyperliquid adapter (mainnet data, testnet orders), paper engine fallback, decision log.
3. Claude proposal provider (JSON schema) wired into the risk gate; Assistant mode end to end.
4. Defined Algo strategy (no randomness), profile engine, backtest on historical candles.
5. Full UI over REST/WebSocket with the new design system.
6. Optional: Avalanche anchoring, additional market adapters.
