import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { D, type Costs } from "@glance/core";
import { HyperliquidInfoClient, INTERVAL_MS, startTimeFor } from "@glance/hyperliquid";
import type { Candle, CandleInterval, Market } from "@glance/shared";
import { CONFIG, type Config } from "../config.js";
import { Events } from "../events.js";
import { fail } from "../http.js";
import { WeightLimiter } from "./limiter.js";

export const HL_CLIENT = Symbol("HL_CLIENT");

export interface FundingRate {
  /** Start of the hour the payment belongs to. */
  hour: number;
  rate: string;
}

const HOUR = 3_600_000;
const BUDGET = 1100, POLL_RESERVE = 350; // of Hyperliquid's 1200 weight per minute
const INFO_WEIGHT = 20;
const FAST_MS = 5_000, SLOW_MS = 120_000;
const CANDLES = 300, CANDLE_WEIGHT = INFO_WEIGHT + CANDLES / 60;
/** Closed candles never change and the forming one follows the mark price, so long intervals can be cached longer. */
const candleTtl = (interval: CandleInterval) => (INTERVAL_MS[interval] >= INTERVAL_MS["15m"] ? 300_000 : 60_000);
const MAX_CACHED_SERIES = 500;
/** Orders need a price at most this old; an older one is fetched again first. */
const QUOTE_MAX_AGE = 10_000;
/** Stops and targets are only judged on prices at most this old. */
export const MARK_MAX_AGE = 30_000;
export const MAX_API_FAILURES = 3;

/**
 * Poll once, serve many: the only place that talks to Hyperliquid. The main DEX and every DEX with an open
 * position refresh every 5 s, the other HIP-3 DEXes every two minutes.
 */
@Injectable()
export class MarketService implements OnApplicationShutdown {
  private readonly log = new Logger(MarketService.name);
  private readonly limiter = new WeightLimiter(BUDGET);
  private readonly markets = new Map<string, Market>();
  private readonly fetchedAt = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly candles = new Map<string, { until: number; data: Promise<Candle[]> }>();
  private dexes: string[] = [""];
  private hot = new Set<string>();
  private timer?: NodeJS.Timeout;
  private failures = 0;
  private lastError: string | null = null;

  constructor(
    @Inject(HL_CLIENT) private readonly hl: HyperliquidInfoClient,
    @Inject(Events) private readonly events: Events,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Start polling. Does not wait for the exchange, so the API can boot while Hyperliquid is down. */
  start(): void {
    void this.loadDexes();
    void this.poll();
    this.timer = setInterval(() => void this.poll(), FAST_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** DEXes that hold open positions refresh at the fast pace. */
  setHotDexes(dexes: Iterable<string>) {
    this.hot = new Set(dexes);
  }

  status() {
    const last = this.fetchedAt.get("") ?? null;
    return { ok: this.failures < MAX_API_FAILURES && last !== null, consecutiveFailures: this.failures, lastUpdate: last, lastError: this.lastError, markets: this.markets.size };
  }

  get failing(): boolean {
    return this.failures >= MAX_API_FAILURES;
  }

  list(): Market[] {
    return [...this.markets.values()].filter((m) => !m.instrument.isDelisted);
  }

  find(coin: string): Market | undefined {
    const m = this.markets.get(coin);
    return m && !m.instrument.isDelisted ? m : undefined;
  }

  get(coin: string): Market {
    if (this.markets.size === 0) throw fail(503, "market_data_unavailable", "Market data is not available yet");
    const m = this.find(coin);
    if (!m) throw fail(404, "unknown_market", `Unknown market: ${coin}`);
    return m;
  }

  /** The market if its price is recent enough to act on. */
  live(coin: string, maxAge = MARK_MAX_AGE): Market | undefined {
    const m = this.find(coin);
    return m && Date.now() - m.snapshot.time <= maxAge ? m : undefined;
  }

  /** A price fresh enough to trade on; fetches it if needed and fails rather than return an old one. */
  async quote(coin: string): Promise<Market> {
    const { dex } = this.get(coin).instrument;
    if (!this.live(coin, QUOTE_MAX_AGE)) await this.refresh(dex);
    const m = this.live(coin, QUOTE_MAX_AGE);
    if (!m) throw fail(503, "stale_price", "No recent price from the exchange, try again shortly");
    return m;
  }

  costs(coin: string): Costs {
    return { takerFee: coin.includes(":") ? this.config.HL_HIP3_TAKER_FEE : this.config.HL_TAKER_FEE, slippage: this.config.SLIPPAGE };
  }

  topByVolume(n: number): string[] {
    return this.list().filter((m) => !m.instrument.dex)
      .sort((a, b) => new D(b.snapshot.dayNtlVlm).cmp(a.snapshot.dayNtlVlm))
      .slice(0, n).map((m) => m.instrument.coin);
  }

  /** Up to 300 candles, oldest first; the last one is still forming and includes the live mark price. */
  async getCandles(coin: string, interval: CandleInterval): Promise<Candle[]> {
    const candles = await this.cachedCandles(coin, interval), last = candles.at(-1), m = this.live(coin);
    if (!last || !m || last.closeTime < m.snapshot.time) return candles;
    const px = m.snapshot.markPx;
    return [...candles.slice(0, -1), { ...last, close: px, high: D.max(last.high, px).toString(), low: D.min(last.low, px).toString() }];
  }

  private cachedCandles(coin: string, interval: CandleInterval): Promise<Candle[]> {
    const key = `${coin}|${interval}`, hit = this.candles.get(key), now = Date.now();
    if (hit && hit.until > now) return hit.data;
    this.get(coin);
    const data = this.call(CANDLE_WEIGHT, POLL_RESERVE, () => this.hl.getCandles(coin, interval, startTimeFor(interval, CANDLES)));
    const entry = { until: now + candleTtl(interval), data };
    this.candles.delete(key);
    this.candles.set(key, entry);
    if (this.candles.size > MAX_CACHED_SERIES) this.candles.delete(this.candles.keys().next().value!);
    data.then(
      // Fetch again as soon as the forming candle closes.
      (cs) => { entry.until = Math.min(entry.until, (cs.at(-1)?.closeTime ?? Infinity) + 1000); },
      () => { if (this.candles.get(key) === entry) this.candles.delete(key); },
    );
    return data;
  }

  /** Hourly funding rates after `since`, oldest first. */
  async fundingSince(coin: string, since: number): Promise<FundingRate[]> {
    const raw = await this.call(INFO_WEIGHT, 0, () =>
      this.hl.info<{ fundingRate: string; time: number }[]>({ type: "fundingHistory", coin, startTime: since + 1 }));
    // Exchange timestamps are a few milliseconds past the hour.
    return raw.map((r) => ({ hour: Math.floor(r.time / HOUR) * HOUR, rate: r.fundingRate })).filter((r) => r.hour > since);
  }

  private async loadDexes() {
    try {
      this.dexes = (await this.call(INFO_WEIGHT, 0, () => this.hl.listDexes())).map((d) => d.name);
    } catch {
      setTimeout(() => void this.loadDexes(), 60_000).unref(); // the main DEX works without the list
    }
  }

  private async poll() {
    const now = Date.now();
    const due = this.dexes.filter((d) => now - (this.fetchedAt.get(d) ?? 0) >= (d === "" || this.hot.has(d) ? FAST_MS - 500 : SLOW_MS));
    await Promise.allSettled(due.map((d) => this.refresh(d)));
  }

  private refresh(dex: string): Promise<void> {
    const running = this.inFlight.get(dex);
    if (running) return running;
    const p = this.call(INFO_WEIGHT, 0, () => this.hl.getMarkets(dex), dex === "").then((markets) => {
      this.fetchedAt.set(dex, Date.now());
      for (const m of markets) this.markets.set(m.instrument.coin, m);
      this.events.emit("markets", markets);
    }, (err: Error) => {
      if (dex !== "") this.fetchedAt.set(dex, Date.now()); // a broken HIP-3 DEX waits for its next turn
      this.log.warn(`Market refresh failed for ${dex || "main"}: ${err.message}`);
    }).finally(() => this.inFlight.delete(dex));
    this.inFlight.set(dex, p);
    return p;
  }

  /** Rate-limit a call. Only the main DEX counts towards the circuit breaker: it is polled constantly, so it shows the exchange's real state. */
  private async call<T>(weight: number, reserve: number, fn: () => Promise<T>, breaker = false): Promise<T> {
    await this.limiter.take(weight, reserve);
    try {
      const out = await fn();
      if (breaker) { this.failures = 0; this.lastError = null; }
      return out;
    } catch (err) {
      if (breaker) { this.failures++; this.lastError = err instanceof Error ? err.message : String(err); }
      throw err;
    }
  }
}
