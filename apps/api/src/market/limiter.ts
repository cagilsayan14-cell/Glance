const WINDOW_MS = 60_000;

/**
 * Hyperliquid allows 1200 request weight per minute per IP. This keeps every call below a budget and lets
 * price polling go ahead of candle requests: a caller only gets weight while `reserve` is left for others.
 */
export class WeightLimiter {
  private used: { at: number; weight: number }[] = [];

  constructor(private readonly budget: number, private readonly now: () => number = Date.now) {}

  /** Milliseconds to wait before this weight fits; 0 means it has been taken. */
  tryTake(weight: number, reserve = 0): number {
    const t = this.now();
    this.used = this.used.filter((u) => u.at > t - WINDOW_MS);
    let total = this.used.reduce((s, u) => s + u.weight, 0);
    if (total + weight <= this.budget - reserve) {
      this.used.push({ at: t, weight });
      return 0;
    }
    for (const u of this.used) {
      total -= u.weight;
      if (total + weight <= this.budget - reserve) return Math.max(1, u.at + WINDOW_MS - t);
    }
    return WINDOW_MS;
  }

  async take(weight: number, reserve = 0): Promise<void> {
    for (let wait = this.tryTake(weight, reserve); wait > 0; wait = this.tryTake(weight, reserve)) {
      await new Promise((r) => setTimeout(r, Math.min(wait, 1000)));
    }
  }
}
