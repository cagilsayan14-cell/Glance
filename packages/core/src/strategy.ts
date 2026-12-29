import type { Candle, CandleInterval, Horizon, LocalizedText, Side } from "@glance/shared";
import { D, sign, type Num } from "./decimal.js";

/** Funding per hour above which one side counts as crowded (0.0015% as a fraction). */
export const CROWDED_FUNDING = "0.000015";

export const HORIZON_INTERVAL: Record<Horizon, CandleInterval> = { scalp: "15m", swing: "1h", position: "4h" };
export const HIGHER_INTERVAL: Partial<Record<CandleInterval, CandleInterval>> = { "15m": "1h", "1h": "4h", "4h": "1d" };

export function ema(values: Num[], n: number): D[] {
  const k = new D(2).div(n + 1), out: D[] = [];
  for (const v of values) {
    const prev = out.at(-1);
    out.push(prev ? new D(v).times(k).plus(prev.times(new D(1).minus(k))) : new D(v));
  }
  return out;
}

/** Average high − low of the last n candles. */
export function averageRange(candles: Candle[], n = 14): D {
  const last = candles.slice(-n);
  return last.reduce((sum, c) => sum.plus(new D(c.high).minus(c.low)), new D(0)).div(last.length);
}

export type SetupScore =
  | { side: Side; points: 0; why: LocalizedText }
  | { side: Side; points: number; why: null; stop: string; barTime: number };

export const MIN_CANDLES = 60;
export const MIN_HIGHER_CANDLES = 55;

/**
 * Algo setup score, 0–100, with the same rules and points as the product demo: the higher timeframe must
 * agree, the trend must be clear, the entry must be a pullback near EMA20, the last closed candle must confirm
 * and funding must not be crowded. The last candle is the one still forming. null = not enough history.
 */
export function scoreSetup(i: { candles: Candle[]; higher: Candle[]; mark: Num; fundingHourly: Num; stopAtr: Num }): SetupScore | null {
  const { candles, higher } = i;
  if (candles.length < MIN_CANDLES || higher.length < MIN_HIGHER_CANDLES) return null;
  const closes = candles.map((c) => c.close), e20s = ema(closes, 20), e20 = e20s.at(-1)!, e50 = ema(closes, 50).at(-1)!;
  const range = averageRange(candles);
  if (range.isZero()) return null;
  const higherCloses = higher.map((c) => c.close), h20 = ema(higherCloses, 20).at(-1)!, h50 = ema(higherCloses, 50).at(-1)!;
  const side: Side = e20.gt(e50) ? "long" : "short", s = sign(side), mark = new D(i.mark);
  const none = (tr: string, en: string): SetupScore => ({ side, points: 0, why: { tr, en } });

  if (h20.gt(h50) !== (side === "long")) return none("Üst zaman diliminde trend ters yönde", "Higher timeframe disagrees");
  const gap = e20.minus(e50).abs().div(range);
  if (gap.lt("0.25")) return none("Belirgin bir trend yok", "No clear trend");
  const extension = mark.minus(e20).times(s).div(range);
  if (extension.gt("1.5")) return none("Fiyat ortalamadan fazla uzaklaştı", "Price is extended, no chasing");
  if (extension.lt(-1)) return none("Fiyat EMA20'nin ters tarafında", "Price is on the wrong side of EMA20");

  // Stop beyond the 10-candle swing, at least stopAtr × range and at most 3 × range away.
  const recent = candles.slice(-10);
  const swing = side === "long" ? D.min(...recent.map((c) => c.low)) : D.max(...recent.map((c) => c.high));
  const distance = D.max(range.times(i.stopAtr), mark.minus(swing).abs().plus(range.times("0.2")));
  if (distance.gt(range.times(3))) return none("Stop mesafesi çok geniş", "Stop is too far away");

  const closed = candles.at(-2)!, before = candles.at(-3)!;
  const confirms = new D(closed.close).minus(closed.open).times(s).gt(0) && new D(closed.close).minus(before.close).times(s).gt(0);
  const crowded = new D(i.fundingHourly).times(s).gt(CROWDED_FUNDING);
  const points = 15
    + (gap.gte(1) ? 25 : gap.gte("0.5") ? 20 : 10)
    + (e20.minus(e20s.at(-6)!).times(s).gt(0) ? 15 : 0)
    + (extension.lte("0.8") ? 20 : 8)
    + (confirms ? 15 : 0)
    + (crowded ? -20 : 10);
  return {
    side, points: Math.max(0, Math.min(100, points)), why: null,
    stop: mark.minus(distance.times(s)).toString(), barTime: candles.at(-1)!.openTime,
  };
}

/** Price must be this far below its average for the assistant's rule-based short (percent). */
const BELOW_AVERAGE_PCT = "-1.5";

/**
 * Rule-based Assistant suggestion, used when no language model is configured. Same rules as the demo:
 * short if price is well below its 50-candle average or longs are crowded, otherwise long.
 */
export function ruleProposal(i: { candles: Candle[]; mark: Num; fundingHourly: Num; stopAtr: Num }): { side: Side; stop: string; reasons: LocalizedText[] } {
  const recent = i.candles.slice(-50), mark = new D(i.mark), funding = new D(i.fundingHourly);
  const average = recent.reduce((sum, c) => sum.plus(c.close), new D(0)).div(recent.length);
  const gap = mark.div(average).minus(1).times(100), below = gap.lt(BELOW_AVERAGE_PCT), crowded = funding.gt(CROWDED_FUNDING);
  const side: Side = below || crowded ? "short" : "long";
  const distance = averageRange(i.candles).times(i.stopAtr);
  const met = (v: boolean) => (v ? { tr: "sağlandı", en: "met" } : { tr: "sağlanmadı", en: "not met" });
  const g = gap.toFixed(2), f = funding.times(100).toFixed(4), limit = new D(CROWDED_FUNDING).times(100).toFixed(4);
  return {
    side, stop: mark.minus(distance.times(sign(side))).toString(),
    reasons: [
      { tr: `Fiyat son ${recent.length} mumun ortalamasına göre %${g}. Fiyat koşulu (%${BELOW_AVERAGE_PCT} altı): ${met(below).tr}.`,
        en: `Price is ${g}% from its ${recent.length}-candle average. Price rule (below ${BELOW_AVERAGE_PCT}%): ${met(below).en}.` },
      { tr: `Funding saatlik %${f}. Funding koşulu (%${limit} üstü): ${met(crowded).tr}.`,
        en: `Funding is ${f}% per hour. Crowding rule (above ${limit}%): ${met(crowded).en}.` },
      side === "long"
        ? { tr: "Short koşullarının hiçbiri sağlanmadı; varsayılan yön: long.", en: "Neither short rule was met, so the default side is long." }
        : { tr: "Short için en az bir koşul sağlandı.", en: "At least one short rule was met." },
      { tr: `Stop mesafesi: son 14 mumun ortalama aralığı × ${i.stopAtr}.`, en: `Stop distance: average range of the last 14 candles × ${i.stopAtr}.` },
    ],
  };
}
