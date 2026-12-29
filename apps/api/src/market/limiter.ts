const WINDOW_MS = 60_000;

/** Prices keep stops working, so they may use the whole budget; candles only get what polling leaves over. */
export type Lane = "prices" | "candles";

/** Hyperliquid allows 1200 request weight per minute per IP. This keeps all calls together below a budget. */
export class WeightLimiter {
  /** Most weight candle requests may use per minute. */
  candleCap: number;
  private used: { at: number; weight: number; lane: Lane }[] = [];

  constructor(private readonly budget: number, private readonly now: () => number = Date.now) {
    this.candleCap = budget;
  }

  /** Milliseconds to wait before this weight fits; 0 means it has been taken. */
  tryTake(weight: number, lane: Lane = "prices"): number {
    const t = this.now();
    this.used = this.used.filter((u) => u.at > t - WINDOW_MS);
    const wait = Math.max(this.waitFor(weight, this.used, this.budget, t),
      lane === "candles" ? this.waitFor(weight, this.used.filter((u) => u.lane === lane), this.candleCap, t) : 0);
    if (wait === 0) this.used.push({ at: t, weight, lane });
    return wait;
  }

  async take(weight: number, lane: Lane): Promise<void> {
    for (let wait = this.tryTake(weight, lane); wait > 0; wait = this.tryTake(weight, lane)) {
      await new Promise((r) => setTimeout(r, Math.min(wait, 1000)));
    }
  }

  private waitFor(weight: number, used: { at: number; weight: number }[], cap: number, t: number): number {
    let total = used.reduce((s, u) => s + u.weight, 0);
    if (total + weight <= cap) return 0;
    for (const u of used) {
      total -= u.weight;
      if (total + weight <= cap) return Math.max(1, u.at + WINDOW_MS - t);
    }
    return WINDOW_MS;
  }
}
