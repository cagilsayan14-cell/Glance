import type { Candle } from "@glance/shared";
import { describe, expect, it } from "vitest";
import { D, averageRange, ema, ruleProposal, scoreSetup } from "../src/index.js";

/** Steady trend with a small zigzag; deterministic. */
const series = (n: number, step: number, start = 1000, wick = 2): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const open = start + step * i, close = open + step;
    return {
      openTime: i * 3_600_000, closeTime: (i + 1) * 3_600_000 - 1, open: String(open), close: String(close),
      high: String(Math.max(open, close) + wick), low: String(Math.min(open, close) - wick), volume: "1", trades: 1,
    };
  });
const flip = (cs: Candle[]) => cs.map((c) => ({ ...c, open: String(4000 - +c.open), close: String(4000 - +c.close), high: String(4000 - +c.low), low: String(4000 - +c.high) }));
const up = series(200, 0.5), markAt = (cs: Candle[], offset: number) => ema(cs.map((c) => c.close), 20).at(-1)!.plus(offset).toString();
const quiet = { fundingHourly: "0", stopAtr: "1.5" };

describe("indicators", () => {
  it("computes EMA and average range", () => {
    expect(ema([1, 2, 3], 3).map(String)).toEqual(["1", "1.5", "2.25"]);
    expect(averageRange(up).toString()).toBe("4.5");
  });
});

describe("scoreSetup", () => {
  it("scores an aligned pullback at the maximum", () => {
    const r = scoreSetup({ candles: up, higher: up, mark: markAt(up, 1), ...quiet })!;
    // 15 + 25 + 15 + 20 + 15 + 10
    expect(r).toMatchObject({ side: "long", points: 100, why: null });
    expect("stop" in r && new D(r.stop).lt(markAt(up, 1))).toBe(true);
  });
  it("is symmetric for shorts", () => {
    const down = flip(up), r = scoreSetup({ candles: down, higher: down, mark: markAt(down, -1), ...quiet })!;
    expect(r).toMatchObject({ side: "short", points: 100 });
    expect("stop" in r && new D(r.stop).gt(markAt(down, -1))).toBe(true);
  });
  it("gives no points when the higher timeframe disagrees, the price is extended or on the wrong side", () => {
    expect(scoreSetup({ candles: up, higher: flip(up), mark: markAt(up, 1), ...quiet })!.why?.en).toContain("Higher timeframe");
    expect(scoreSetup({ candles: up, higher: up, mark: markAt(up, 8), ...quiet })!.why?.en).toContain("extended");
    expect(scoreSetup({ candles: up, higher: up, mark: markAt(up, -6), ...quiet })!.why?.en).toContain("wrong side");
  });
  it("gives no points without a trend or with a stop that is too far", () => {
    expect(scoreSetup({ candles: series(200, 0.001), higher: up, mark: markAt(series(200, 0.001), 0), ...quiet })!.why?.en).toContain("trend");
    expect(scoreSetup({ candles: up, higher: up, mark: markAt(up, 1), fundingHourly: "0", stopAtr: "3.5" })!.why?.en).toContain("Stop");
  });
  it("penalises crowded funding only on the crowded side (0.0015% per hour is a fraction of 0.000015)", () => {
    const points = (fundingHourly: string) => scoreSetup({ candles: up, higher: up, mark: markAt(up, 1), fundingHourly, stopAtr: "1.5" })!.points;
    expect(points("0.000016")).toBe(70);
    expect(points("0.0000125")).toBe(100); // the normal base rate is not crowded
    expect(points("-0.0001")).toBe(100);
  });
  it("needs enough history and is deterministic", () => {
    expect(scoreSetup({ candles: up.slice(-59), higher: up, mark: 1, ...quiet })).toBeNull();
    const i = { candles: up, higher: up, mark: markAt(up, 1), ...quiet };
    expect(scoreSetup(i)).toEqual(scoreSetup(i));
  });
});

describe("ruleProposal", () => {
  const last = up.at(-1)!.close;
  it("is long by default, short below the average or when longs are crowded", () => {
    expect(ruleProposal({ candles: up, mark: last, fundingHourly: "0", stopAtr: "1.5" }).side).toBe("long");
    expect(ruleProposal({ candles: up, mark: "1000", fundingHourly: "0", stopAtr: "1.5" }).side).toBe("short");
    expect(ruleProposal({ candles: up, mark: last, fundingHourly: "0.00002", stopAtr: "1.5" }).side).toBe("short");
  });
  it("puts the stop at average range × multiplier", () => {
    const r = ruleProposal({ candles: up, mark: "1100", fundingHourly: "0", stopAtr: "2" });
    expect(new D(r.stop).minus(1100).abs().toString()).toBe("9");
  });
});
