import Decimal from "decimal.js";

/** Own Decimal constructor: high precision and never exponent notation, so toString() is always a plain number. */
export const D = Decimal.clone({ precision: 40, toExpNeg: -40, toExpPos: 60 });
export type D = Decimal;
export type Num = Decimal.Value;

export const { ROUND_UP, ROUND_DOWN, ROUND_CEIL, ROUND_FLOOR, ROUND_HALF_UP } = Decimal;

/** +1 for long, −1 for short. */
export const sign = (side: "long" | "short"): 1 | -1 => (side === "long" ? 1 : -1);
