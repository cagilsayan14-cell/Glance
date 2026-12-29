import { D, ROUND_CEIL, ROUND_DOWN, ROUND_FLOOR, ROUND_HALF_UP, type Num } from "./decimal.js";

const MAX_SIG_FIGS = 5;
const MAX_PERP_DECIMALS = 6;

/**
 * Round to Hyperliquid's perp tick rules: at most 5 significant figures and at most (6 − szDecimals)
 * decimals; whole numbers are always valid.
 */
export function roundPrice(price: Num, szDecimals: number, dir: "up" | "down" | "nearest" = "nearest"): D {
  const p = new D(price);
  if (p.isInteger()) return p;
  const decimals = Math.max(0, Math.min(MAX_PERP_DECIMALS - szDecimals, MAX_SIG_FIGS - 1 - p.e));
  return p.toDecimalPlaces(decimals, dir === "up" ? ROUND_CEIL : dir === "down" ? ROUND_FLOOR : ROUND_HALF_UP);
}

/** Sizes always round down, so rounding can never add risk. */
export const roundSize = (size: Num, szDecimals: number): D => new D(size).toDecimalPlaces(szDecimals, ROUND_DOWN);
