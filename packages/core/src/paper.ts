import type { CloseReason, OrderDraft, Side } from "@glance/shared";
import { D, sign, type Num } from "./decimal.js";
import { liquidationPrice } from "./liquidation.js";
import { amount, type Costs } from "./order.js";

/**
 * Paper futures engine: pure functions, no clock, no I/O, no randomness.
 * An entry behaves like an immediate-or-cancel limit order at the order's expectedFill, the price the risk
 * gate used, so a fill can never be worse than what was checked.
 */

export interface PaperFill {
  price: string;
  fee: string;
  margin: string;
  liquidationPrice: string;
  /** Loss at the stop from the actual fill, fees included. */
  risk: string;
}

/** null when the market has moved past the order's limit: nothing is filled and nothing changes. */
export function fillEntry(o: OrderDraft, mark: Num, maxLeverage: number, costs: Costs): PaperFill | null {
  const s = sign(o.side), m = new D(mark), limit = new D(o.expectedFill), size = new D(o.size);
  if (m.minus(limit).times(s).gt(0)) return null;
  const slipped = m.times(new D(1).plus(new D(costs.slippage).times(s)));
  const price = new D(amount(o.side === "long" ? D.min(slipped, limit) : D.max(slipped, limit)));
  // The stop has already been crossed, so there is no trade left to open.
  const dist = price.minus(o.stop).times(s);
  if (dist.lte(0) || m.minus(o.stop).times(s).lte(0)) return null;
  const margin = size.times(price).div(o.leverage);
  return {
    price: price.toString(),
    fee: amount(size.times(price).times(costs.takerFee)),
    margin: amount(margin),
    liquidationPrice: amount(liquidationPrice({ side: o.side, entry: price, size, margin, maxLeverage })),
    risk: amount(size.times(dist.plus(price.plus(o.stop).times(costs.takerFee)))),
  };
}

export interface OpenPosition {
  side: Side;
  size: Num;
  entryPrice: Num;
  stop: Num;
  target: Num;
  margin: Num;
  /** Net funding so far; negative = paid. */
  funding: Num;
  maxLeverage: number;
}

export const unrealizedPnl = (p: Pick<OpenPosition, "side" | "size" | "entryPrice">, mark: Num): D =>
  new D(mark).minus(p.entryPrice).times(sign(p.side)).times(p.size);

/** Current liquidation price: funding changes the margin the position holds. */
export const currentLiquidationPrice = (p: OpenPosition): D =>
  liquidationPrice({ side: p.side, entry: p.entryPrice, size: p.size, margin: new D(p.margin).plus(p.funding), maxLeverage: p.maxLeverage });

/** What the mark price triggers, if anything. The worst outcome wins when several levels were passed at once. */
export function trigger(p: OpenPosition, mark: Num): Exclude<CloseReason, "manual"> | null {
  const s = sign(p.side), m = new D(mark), liq = currentLiquidationPrice(p);
  if ((p.side === "short" || liq.gt(0)) && m.minus(liq).times(s).lte(0)) return "liquidation";
  if (m.minus(p.stop).times(s).lte(0)) return "stop";
  if (m.minus(p.target).times(s).gte(0)) return "target";
  return null;
}

export interface PaperExit {
  price: string;
  fee: string;
  /** Price P&L only, before fees and funding. */
  grossPnl: string;
}

/**
 * Exit fill.
 * - stop and manual: market order at the mark, with slippage. A price that gapped past the stop fills at the gap.
 * - target: fills at the target price, never better.
 * - liquidation: the whole remaining margin is lost, no extra fee.
 */
export function fillExit(p: OpenPosition, reason: CloseReason, mark: Num, costs: Costs): PaperExit {
  const s = sign(p.side), size = new D(p.size);
  if (reason === "liquidation") {
    return { price: amount(currentLiquidationPrice(p)), fee: "0", grossPnl: amount(new D(p.margin).plus(p.funding).negated()) };
  }
  const price = new D(amount(reason === "target" ? p.target : new D(mark).times(new D(1).minus(new D(costs.slippage).times(s)))));
  return { price: price.toString(), fee: amount(size.times(price).times(costs.takerFee)), grossPnl: amount(unrealizedPnl(p, price)) };
}

/** Hourly funding from the position's side: positive = received. Longs pay when the rate is positive (domain.md §6). */
export const fundingPayment = (p: Pick<OpenPosition, "side" | "size">, oraclePrice: Num, rate: Num): D =>
  new D(p.size).times(oraclePrice).times(rate).times(-sign(p.side));
