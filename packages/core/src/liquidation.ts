import type { Side } from "@glance/shared";
import { D, sign, type Num } from "./decimal.js";

/** Maintenance margin rate: half of the initial margin at max leverage (domain.md §2). */
export const maintenanceRate = (maxLeverage: number): D => new D(1).div(new D(2).times(maxLeverage));

/**
 * Isolated-margin liquidation price (domain.md §3). `margin` is what the position holds now: the initial
 * margin plus or minus funding, so funding moves the result. 0 means a long that cannot be liquidated.
 */
export function liquidationPrice(p: { side: Side; entry: Num; size: Num; margin: Num; maxLeverage: number }): D {
  const s = sign(p.side), l = maintenanceRate(p.maxLeverage), entry = new D(p.entry), size = new D(p.size);
  const available = new D(p.margin).minus(size.times(entry).times(l));
  return D.max(0, entry.minus(available.div(size).times(s).div(new D(1).minus(l.times(s)))));
}
