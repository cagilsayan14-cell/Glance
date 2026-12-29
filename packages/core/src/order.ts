import type { GateCheck, OrderDraft, Side } from "@glance/shared";
import { D, sign, type Num } from "./decimal.js";
import { roundPrice, roundSize } from "./instrument.js";
import { liquidationPrice } from "./liquidation.js";

/** Derived amounts are kept to 8 decimals; prices and sizes already follow the instrument's rules. */
export const amount = (v: Num): string => new D(v).toDecimalPlaces(8).toString();

/** Exchange rules an order depends on. */
export interface OrderInstrument {
  coin: string;
  szDecimals: number;
  maxLeverage: number;
}

/** Execution costs. Rates come from config, not from code. */
export interface Costs {
  /** Taker fee as a fraction of notional, e.g. "0.00045". */
  takerFee: Num;
  /** Expected slippage as a fraction, e.g. "0.0005". */
  slippage: Num;
}

export interface BuildOrderInput {
  instrument: OrderInstrument;
  side: Side;
  mark: Num;
  stop: Num;
  /** Exactly one of rr and target. */
  rr?: Num;
  target?: Num;
  leverage: number;
  /** R: the most this trade may lose at the stop. */
  riskAmount: Num;
  costs: Costs;
}

/**
 * Round everything to the instrument's rules, then size the position.
 *
 * Size = riskAmount / (|fill − stop| + entry and exit fee per unit). domain.md §4 gives the formula without
 * fees, but §5 rule 3 requires risk plus fees to fit in riskAmount, so sizing without fees would fail the gate
 * on every order. With takerFee = 0 this is exactly the §4 formula.
 */
export function buildOrder(i: BuildOrderInput): OrderDraft {
  const s = sign(i.side), { szDecimals, maxLeverage, coin } = i.instrument;
  const away = i.side === "long" ? "up" : "down", back = i.side === "long" ? "down" : "up";
  const entry = roundPrice(i.mark, szDecimals);
  const fill = roundPrice(entry.times(new D(1).plus(new D(i.costs.slippage).times(s))), szDecimals, away);
  const stop = roundPrice(i.stop, szDecimals, back);
  const dist = fill.minus(stop).times(s);
  // Rounded away from the entry, so a target at exactly the minimum R:R still meets it after rounding.
  const target = i.target !== undefined
    ? roundPrice(i.target, szDecimals)
    : roundPrice(fill.plus(dist.times(i.rr ?? 0).times(s)), szDecimals, away);

  const feePerUnit = fill.plus(stop).times(i.costs.takerFee);
  const size = dist.gt(0) ? roundSize(new D(i.riskAmount).div(dist.plus(feePerUnit)), szDecimals) : new D(0);
  const notional = size.times(fill), margin = notional.div(i.leverage), fees = size.times(feePerUnit);
  return {
    coin, side: i.side, leverage: i.leverage,
    entry: entry.toString(), expectedFill: fill.toString(), stop: stop.toString(), target: target.toString(),
    size: size.toString(), notional: amount(notional), margin: amount(margin),
    liquidationPrice: size.gt(0) ? amount(liquidationPrice({ side: i.side, entry: fill, size, margin, maxLeverage })) : "0",
    estimatedFees: amount(fees),
    risk: amount(size.times(dist).plus(fees)),
    rr: dist.gt(0) ? amount(target.minus(fill).times(s).div(dist)) : "0",
  };
}

export interface GateLimits {
  minRr: Num;
  /** Most one trade may lose, in USDC. */
  riskAmount: Num;
  /** Most all open positions together may lose, in USDC. */
  maxOpenRisk: Num;
  maxPositions: number;
  maxLeverage: number;
}

export interface GateContext {
  openRisk: Num;
  openPositions: number;
  availableBalance: Num;
}

/** Liquidation must be at least this many stop distances beyond the stop (domain.md §5 rule 7). */
const LIQUIDATION_BUFFER = "0.5";

/**
 * The risk gate (domain.md §5). Every number is recomputed from the order's prices, size and leverage;
 * the draft's own risk, R:R, margin and liquidation fields are never trusted.
 */
export function riskGate(o: OrderDraft, instrument: OrderInstrument, limits: GateLimits, ctx: GateContext, costs: Costs): GateCheck[] {
  const s = sign(o.side), fill = new D(o.expectedFill), stop = new D(o.stop), target = new D(o.target), size = new D(o.size);
  const dist = fill.minus(stop).times(s), gain = target.minus(fill).times(s);
  const stopOk = stop.gt(0) && dist.gt(0), sizeOk = size.gt(0);
  const rr = stopOk ? gain.div(dist) : new D(0);
  const risk = size.times(dist.plus(fill.plus(stop).times(costs.takerFee)));
  const total = risk.plus(ctx.openRisk);
  const levCap = Math.min(limits.maxLeverage, instrument.maxLeverage);
  const levOk = Number.isInteger(o.leverage) && o.leverage >= 1 && o.leverage <= levCap;
  const priced = sizeOk && fill.gt(0) && o.leverage > 0;
  const margin = priced ? size.times(fill).div(o.leverage) : new D(0);
  const liq = priced ? liquidationPrice({ side: o.side, entry: fill, size, margin, maxLeverage: instrument.maxLeverage }) : new D(0);
  const liqLimit = stop.minus(dist.times(LIQUIDATION_BUFFER).times(s));

  const check = (id: GateCheck["id"], ok: boolean, value: Num, limit: Num): GateCheck =>
    ({ id, ok, value: amount(value), limit: amount(limit) });
  return [
    check("size", sizeOk, size, 0),
    check("stop", stopOk, stop, fill),
    check("target", target.gt(0) && gain.gt(0), target, fill),
    check("rr", stopOk && rr.gte(limits.minRr), rr, limits.minRr),
    check("risk", stopOk && risk.gt(0) && risk.lte(limits.riskAmount), risk, limits.riskAmount),
    check("total_risk", stopOk && total.lte(limits.maxOpenRisk), total, limits.maxOpenRisk),
    check("positions", ctx.openPositions < limits.maxPositions, ctx.openPositions, limits.maxPositions),
    check("leverage", levOk, o.leverage, levCap),
    check("liquidation", priced && stopOk && liq.minus(liqLimit).times(s).lte(0), liq, liqLimit),
    check("margin", priced && margin.lte(ctx.availableBalance), margin, ctx.availableBalance),
  ];
}

export const gatePassed = (checks: GateCheck[]): boolean => checks.length > 0 && checks.every((c) => c.ok);
