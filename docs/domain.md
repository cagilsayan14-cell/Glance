# GLANCE domain guide

This guide explains the trading concepts GLANCE is built on, for everyone on the team and for Claude Code.
Read it before writing code that touches prices, orders, positions or risk.
Domain owner: Çağıl. Any change to the rules here, and any PR that touches trading logic, needs his review.

All formulas and numbers below are what GLANCE implements. Where Hyperliquid behaves differently in a detail, Hyperliquid's documentation wins and this guide gets updated.

## 1. Markets and instruments

GLANCE trades **perpetual futures ("perps")**: contracts that track an asset's price, have no expiry, and can be held long (betting the price rises) or short (betting it falls).

- **Venue:** Hyperliquid. Market data is read from **mainnet** (public, no key). Orders go to **testnet** (fake money, real matching engine). A built-in paper engine is the fallback.
- **Assets:** crypto (BTC, ETH, SOL…) and, via HIP-3 markets, non-crypto perps such as stocks, indices and metals. All trade 24/7.
- **Instrument data comes from the exchange, never hard-coded:** symbol, asset id, max leverage, size decimals, price tick rules. Read it from Hyperliquid's `meta` info endpoint and cache it.
- **Mark price:** the price used for P&L and liquidation. It combines external exchange prices with Hyperliquid's own order book, so one odd trade cannot trigger liquidations. Use mark price, not last trade, for anything risk-related.

## 2. Leverage and margin

- **Notional** = size × price. A position of 0.1 BTC at 60,000 has a notional of 6,000 USDC.
- **Leverage** is an integer from 1 to the instrument's max leverage (it differs per asset, up to about 40x on the largest).
- **Initial margin** = notional ÷ leverage. This is the collateral locked to open the position.
- **Maintenance margin rate** `mmr = 1 / (2 × maxLeverage)`, i.e. half of the initial margin at max leverage. For a 40x asset that is 1.25%.
- **GLANCE uses isolated margin only:** each position has its own margin, and a loss on one position never touches another.

**Leverage does not change risk in GLANCE.** Risk is fixed by the stop and the size (section 4). Leverage only decides how much margin is locked. Higher leverage means less margin locked, but a liquidation price closer to entry.

## 3. Liquidation

A position is liquidated when its equity falls below the maintenance margin. For an isolated position at entry (before funding and price moves), the liquidation price is:

```
side = +1 for long, -1 for short
l    = mmr = 1 / (2 × maxLeverage)

liqPrice = entry × (1 − side × (1/leverage − l) / (1 − side × l))
```

This follows Hyperliquid's formula `liq = price − side × marginAvailable / size / (1 − l × side)`, with `marginAvailable = size × entry × (1/leverage − l)`. Funding payments move the real liquidation price over time, so recompute it while the position is open.

## 4. Risk, stop and position size

- **Stop** (stop-loss): the price at which GLANCE exits a losing trade. **Every order must have one.**
- **Target** (take-profit): the price at which it exits a winning trade.
- **R** = the money lost if the stop is hit. The user's plan sets R as a % of balance (risk per trade).
- **Expected fill** = entry adjusted for slippage: `entry × (1 + side × slippage)`. Default slippage 0.05%.
- **Size** = `riskAmount / |expectedFill − stop|`
- **R:R** (reward to risk) = `|target − expectedFill| / |expectedFill − stop|`

### Worked example

Balance 10,000 USDC, risk per trade 1% (R = 100 USDC). BTC long, entry 60,000, stop 58,800, min R:R 2.5, max leverage 40x (mmr 1.25%).

| Step | Value |
|---|---|
| Expected fill | 60,000 × 1.0005 = 60,030 |
| Distance to stop | 60,030 − 58,800 = 1,230 |
| Size | 100 / 1,230 = 0.0813 BTC |
| Notional | ≈ 4,880 USDC |
| Target at 1:2.5 | 60,030 + 2.5 × 1,230 = 63,105 |

The same trade at different leverage:

| Leverage | Margin locked | Liquidation price | Risk gate |
|---|---|---|---|
| 5x | 976 | ≈ 48,632 | passes |
| 10x | 488 | ≈ 54,711 | passes |
| 20x | 244 | ≈ 57,750 | passes |
| 40x | 122 | ≈ 59,270 | **rejected**: liquidation comes before the stop |

The loss at the stop is 100 USDC at every leverage. Only the margin and the liquidation price change.

## 5. The risk gate

Deterministic code. It decides; the model only proposes. An order is rejected, with the reason logged, unless all of these hold:

1. A stop is set and lies on the losing side of the expected fill.
2. R:R, recomputed from the order's own prices, is at least the plan's minimum.
3. `size × |expectedFill − stop| + estimated fees ≤ riskAmount` (per-trade limit).
4. Total open risk across positions stays within the plan's limit.
5. Open positions stay below the plan's maximum.
6. Leverage ≤ plan's max leverage ≤ instrument's max leverage.
7. **The liquidation price lies beyond the stop**, with a buffer (default: at least 0.5 × the stop distance further away).
8. Initial margin ≤ available balance.
9. Size and price are rounded to the instrument's rules **before** the checks, and the checks run on the rounded values.

Checks run again at approval and at send time. A result from an earlier step is never trusted.

## 6. Costs

- **Trading fees:** taker for market orders, maker for resting limit orders. Read the current rates from Hyperliquid's fee schedule and keep them in config, never in code.
- **Funding:** on Hyperliquid, funding is paid **every hour** between longs and shorts. Positive funding means longs pay shorts. It changes equity, and therefore the liquidation price, while a position is open. Log every funding payment as a ledger entry.
- **Slippage:** the difference between the expected and the actual fill. Record the actual fill and compare it with the expected one.

## 7. Order lifecycle

```
plan → proposal (agent or strategy) → risk gate → [Assistant: user approves] → entry order
     → fill → position (with stop and target trigger orders) → close (stop | target | manual | liquidation)
```

Every arrow writes a decision-log entry: proposal, rejection with its reason, approval, fill, funding, close.

## 8. Hyperliquid specifics

- **Agent (API) wallet:** the user's main wallet authorises an agent wallet that can place and cancel orders but **cannot withdraw**. The server holds only the agent wallet's key, in `.env`. The main wallet's private key never enters code, config, logs or chat.
- **Testnet:** the faucet gives 1,000 test USDC, but only to an address that has deposited on mainnet. Test balances and prices on testnet can differ from mainnet; log both when they differ.
- **Rounding:** sizes are rounded to the asset's `szDecimals`. Prices must follow Hyperliquid's tick rules (limited significant figures and decimals). An order that breaks them is rejected by the exchange, so round in the adapter.
- **HIP-3 markets** (stocks, indices, metals) are deployed by third parties and may not exist on testnet. Check availability per market.
- **Data that crypto perps have and others may not:** funding, open interest and liquidation data exist for all perps. Long/short account ratios do not come from Hyperliquid; leave them out or label the source.

## 9. Glossary

| Term | Meaning |
|---|---|
| Long / short | Profit if the price rises / falls |
| Perp | Futures contract with no expiry, kept near spot by funding |
| Mark price | Robust reference price used for P&L and liquidation |
| Notional | Size × price |
| Leverage | Notional ÷ margin |
| Initial margin | Collateral to open a position |
| Maintenance margin | Minimum equity to keep it open |
| Liquidation | Forced close when equity < maintenance margin |
| Funding | Periodic payment between longs and shorts (hourly on Hyperliquid) |
| R | Money at risk if the stop is hit |
| R:R | Reward to risk ratio |
| Slippage | Gap between expected and actual fill price |
| Taker / maker | Order that takes liquidity (market) / adds it (resting limit) |
| Paper trading | Simulated trading with fake money on real prices |
