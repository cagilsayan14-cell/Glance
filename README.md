# GLANCE

Two-mode AI-assisted trading agent on Hyperliquid (TED University CMPE 491/492).

- Live demo: https://cagilsayan14-cell.github.io/Glance/
- Team rules and architecture: `CLAUDE.md` · Trading concepts and formulas: `docs/domain.md` · Tasks: `docs/tasks.md`

## Development

Requires Node.js 22 and pnpm (`corepack enable`).

```bash
pnpm install
pnpm test        # all packages
pnpm typecheck
pnpm hl:smoke    # live, read-only check against the Hyperliquid API
pnpm api:db      # local PostgreSQL (no Docker needed)
pnpm api:dev     # backend on http://localhost:3001
```

## Packages

| Path | What |
|---|---|
| `packages/shared` | Shared domain types |
| `packages/hyperliquid` | Hyperliquid read-only market data client |
| `packages/core` | Risk gate, sizing, liquidation, paper engine, strategy (pure functions) |
| `packages/ledger` | Hash-chained decision log |
| `apps/api` | NestJS backend: `docs/api.md` · deployment: `docs/deploy.md` |
| `apps/web` | React frontend (coming) |

The repo root still serves the original static demo through GitHub Pages until `apps/web` replaces it.

---

# GLANCE demo

Clickable demo of GLANCE, a two-mode AI trading agent (Assistant + Algo trading). English by default, Turkish via the TR button.
Orders never reach an exchange (paper trading).

## Run

- **Easiest:** double-click `GLANCE-ac.html`. No install needed.
- **With the local server (Node.js 18+):** double-click `baslat-windows.bat` on Windows, or run `npm start` and open http://localhost:3000.
  The server forwards market-data requests to OKX, so live data is most reliable this way.

## Data

| Data | Source |
|---|---|
| Price, 24h change, volume | OKX public API, refreshed every 20 s |
| Candles | OKX public API |
| Funding | OKX public API |
| Long/short account ratio | OKX public API (pairs without data show a faded estimate) |
| Liquidation heatmap | Estimated, modelled around the live price (a paid feed such as Coinglass in the real product) |

If OKX can't be reached, the demo falls back to sample data and the header shows **Sample data** instead of **Live · OKX**.
No API keys are used; only public, read-only endpoints.

## Risk settings

Balance, risk per trade, total open risk, max positions, min R:R and stop distance are set by each user and saved in the browser.
The High / Medium / Low profiles only provide starting values. Every order must pass the same risk gate (`js/risk.js`); the assistant runs it again on approval.

## Pages

| Page | Content |
|---|---|
| `index.html` | Home: the two modes |
| `asistan.html` | Assistant: plan picker, agent chat, proposal card, approve / adjust / cancel |
| `algo.html` | Algo trading: High / Medium / Low risk and Manual profiles, live terminal after Start |
| `piyasa.html` | Long/short table, liquidation heatmap, funding |
| `kayit.html` | Hash-chained decision log with "Why?" details and chain verification |

Charts: TradingView Lightweight Charts (Apache 2.0), bundled in `public/vendor`.
