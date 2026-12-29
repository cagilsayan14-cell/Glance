import { describe, expect, it } from "vitest";
import {
  D, buildOrder, currentLiquidationPrice, fillEntry, fillExit, fundingPayment, gatePassed, liquidationPrice, riskGate,
  roundPrice, roundSize, trigger, unrealizedPnl, type GateContext, type GateLimits, type OpenPosition,
} from "../src/index.js";

// The worked example of docs/domain.md §4.
const btc = { coin: "BTC", szDecimals: 5, maxLeverage: 40 };
const free = { takerFee: 0, slippage: "0.0005" };
const costs = { takerFee: "0.00045", slippage: "0.0005" };
const limits: GateLimits = { minRr: "2.5", riskAmount: 100, maxOpenRisk: 300, maxPositions: 3, maxLeverage: 40 };
const ctx: GateContext = { openRisk: 0, openPositions: 0, availableBalance: 10_000 };
const long = (leverage = 5, c: typeof free | typeof costs = free) =>
  buildOrder({ instrument: btc, side: "long", mark: 60_000, stop: 58_800, rr: "2.5", leverage, riskAmount: 100, costs: c });
const failed = (o: ReturnType<typeof long>, l = limits, x = ctx, c: typeof free | typeof costs = costs) =>
  riskGate(o, btc, l, x, c).filter((k) => !k.ok).map((k) => k.id);

describe("rounding", () => {
  it("follows Hyperliquid's tick rules", () => {
    expect(roundPrice("97180.57", 5).toString()).toBe("97181"); // 5 significant figures
    expect(roundPrice("123456", 5).toString()).toBe("123456"); // whole numbers are always valid
    expect(roundPrice("1.234567", 0).toString()).toBe("1.2346");
    expect(roundPrice("0.0123456", 0).toString()).toBe("0.012346"); // 6 decimals at most
    expect(roundPrice("0.0123456", 2).toString()).toBe("0.0123"); // 6 − szDecimals
    expect(roundPrice("0.00001234", 0, "up").toString()).toBe("0.000013");
  });
  it("rounds sizes down and never uses exponent notation", () => {
    expect(roundSize("0.0813008", 5).toString()).toBe("0.0813");
    expect(roundSize("0.00000019", 7).toString()).toBe("0.0000001");
  });
});

describe("domain.md worked example (no fees)", () => {
  const o = long();
  it("matches fill, size, notional and target", () => {
    expect(o.expectedFill).toBe("60030");
    expect(o.size).toBe("0.0813");
    expect(new D(o.notional).toFixed(0)).toBe("4880");
    expect(o.target).toBe("63105");
  });
  it.each([[5, "976", 48_632, true], [10, "488", 54_711, true], [20, "244", 57_750, true], [40, "122", 59_270, false]] as const)(
    "%ix leverage", (lev, margin, liq, passes) => {
      const x = long(lev);
      expect(new D(x.margin).toFixed(0)).toBe(margin);
      expect(new D(x.liquidationPrice).minus(liq).abs().lte(1)).toBe(true);
      expect(new D(x.risk).minus(100).abs().lt("0.01")).toBe(true); // leverage never changes risk
      expect(failed(x, limits, ctx, free)).toEqual(passes ? [] : ["liquidation"]);
    });
});

describe("sizing with fees", () => {
  it("keeps risk plus fees within R, for longs and shorts", () => {
    for (const side of ["long", "short"] as const) {
      const o = buildOrder({ instrument: btc, side, mark: 60_000, stop: side === "long" ? 58_800 : 61_200, rr: "2.5", leverage: 5, riskAmount: 100, costs });
      expect(new D(o.risk).lte(100)).toBe(true);
      expect(new D(o.risk).gt("99.9")).toBe(true);
      expect(gatePassed(riskGate(o, btc, limits, ctx, costs))).toBe(true);
    }
  });
  it("shows why the fee-free formula cannot be used: the gate rejects it", () => {
    expect(failed(long(5, free))).toEqual(["risk"]);
  });
  it("still meets the minimum R:R after rounding, across price scales", () => {
    for (const [mark, sz] of [["97180.5", 5], ["3312.77", 4], ["187.313", 2], ["0.51237", 0], ["0.0123456", 0]] as const)
      for (const side of ["long", "short"] as const) {
        const instrument = { coin: "X", szDecimals: sz, maxLeverage: 20 };
        const stop = new D(mark).times(side === "long" ? "0.98" : "1.02");
        const o = buildOrder({ instrument, side, mark, stop, rr: "2", leverage: 3, riskAmount: 100, costs });
        expect(riskGate(o, instrument, { ...limits, minRr: "2" }, ctx, costs).filter((c) => !c.ok)).toEqual([]);
      }
  });
});

describe("risk gate", () => {
  const ok = long(5, costs);
  it("passes a valid order", () => expect(failed(ok)).toEqual([]));
  it("rejects a stop on the wrong side", () => {
    const o = buildOrder({ instrument: btc, side: "long", mark: 60_000, stop: 61_000, target: 65_000, leverage: 5, riskAmount: 100, costs });
    expect(failed(o)).toEqual(expect.arrayContaining(["size", "stop", "risk"]));
  });
  it("rejects a missing stop", () => expect(failed({ ...ok, stop: "0" })).toContain("stop"));
  it("rejects a target on the wrong side", () => expect(failed({ ...ok, target: "59000" })).toEqual(["target", "rr"]));
  it("rejects a low R:R", () => expect(failed({ ...ok, target: "62000" })).toEqual(["rr"]));
  it("ignores the draft's own numbers", () => {
    expect(failed({ ...ok, size: "0.2", risk: "1", margin: "1", rr: "99" })).toEqual(["risk"]);
  });
  it("counts risk that is already open", () => expect(failed(ok, limits, { ...ctx, openRisk: 250 })).toEqual(["total_risk"]));
  it("caps open positions", () => expect(failed(ok, limits, { ...ctx, openPositions: 3 })).toEqual(["positions"]));
  it("caps leverage by the plan and by the instrument", () => {
    expect(failed(ok, { ...limits, maxLeverage: 4 })).toEqual(["leverage"]);
    expect(failed({ ...ok, leverage: 2.5 })).toEqual(["leverage"]);
    const o = riskGate(ok, { ...btc, maxLeverage: 3 }, limits, ctx, costs);
    expect(o.find((c) => c.id === "leverage")?.ok).toBe(false);
  });
  it("rejects a margin above the available balance", () => expect(failed(ok, limits, { ...ctx, availableBalance: 500 })).toEqual(["margin"]));
  it("mirrors the liquidation rule for shorts", () => {
    const short = (leverage: number) => buildOrder({ instrument: btc, side: "short", mark: 60_000, stop: 61_200, rr: "2.5", leverage, riskAmount: 100, costs });
    expect(failed(short(20))).toEqual([]);
    expect(failed(short(40))).toEqual(["liquidation"]);
  });
});

describe("paper engine", () => {
  const o = long(5, costs);
  const pos: OpenPosition = { side: "long", size: "0.08", entryPrice: "60030", stop: "58800", target: "63105", margin: "960.48", funding: "0", maxLeverage: 40 };

  it("fills with slippage, never worse than the checked price", () => {
    expect(fillEntry(o, 60_000, 40, costs)!.price).toBe("60030");
    expect(fillEntry(o, 60_020, 40, costs)!.price).toBe("60030");
    expect(fillEntry(o, 59_900, 40, costs)!.price).toBe("59929.95");
    for (const mark of [59_000, 59_900, 60_000, 60_030]) expect(new D(fillEntry(o, mark, 40, costs)!.risk).lte(100)).toBe(true);
  });
  it("does not fill once the price has moved past the limit or the stop", () => {
    expect(fillEntry(o, 60_031, 40, costs)).toBeNull();
    expect(fillEntry(o, 58_800, 40, costs)).toBeNull();
  });
  it("triggers on the mark price", () => {
    expect(trigger(pos, 60_000)).toBeNull();
    expect(trigger(pos, 58_800)).toBe("stop");
    expect(trigger(pos, 63_105)).toBe("target");
    expect(trigger(pos, 40_000)).toBe("liquidation");
    const short: OpenPosition = { ...pos, side: "short", stop: "61230", target: "57000" };
    expect(trigger(short, 61_230)).toBe("stop");
    expect(trigger(short, 57_000)).toBe("target");
    expect(trigger(short, 90_000)).toBe("liquidation");
  });
  it("fills a gapped stop at the gap and a target at the target", () => {
    expect(new D(fillExit(pos, "stop", 58_000, costs).price).toString()).toBe("57971");
    expect(fillExit(pos, "target", 64_000, costs)).toMatchObject({ price: "63105", grossPnl: "246" });
  });
  it("loses exactly the margin on liquidation", () => {
    expect(fillExit(pos, "liquidation", 40_000, costs)).toMatchObject({ fee: "0", grossPnl: "-960.48" });
    // 10 USDC of funding was already paid from the margin, so the total loss is still the margin.
    expect(fillExit({ ...pos, funding: "-10" }, "liquidation", 40_000, costs).grossPnl).toBe("-950.48");
  });
  it("charges funding to longs when the rate is positive and moves the liquidation price", () => {
    expect(fundingPayment(pos, 60_000, "0.0000125").toString()).toBe("-0.06");
    expect(fundingPayment({ ...pos, side: "short" }, 60_000, "0.0000125").toString()).toBe("0.06");
    expect(currentLiquidationPrice({ ...pos, funding: "-10" }).gt(currentLiquidationPrice(pos))).toBe(true);
  });
  it("computes unrealised P&L by side", () => {
    expect(unrealizedPnl(pos, 61_030).toString()).toBe("80");
    expect(unrealizedPnl({ ...pos, side: "short" }, 61_030).toString()).toBe("-80");
  });
  it("cannot liquidate an unleveraged long", () => {
    expect(liquidationPrice({ side: "long", entry: 100, size: 1, margin: 100, maxLeverage: 40 }).toString()).toBe("0");
  });
});
