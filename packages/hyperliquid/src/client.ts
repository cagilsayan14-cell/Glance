import Decimal from "decimal.js";
import type {
  Candle, CandleInterval, Instrument, Market, MarketDataProvider, MarketSnapshot, Network, PerpDex, TimestampMs,
} from "@glance/shared";
import { HL_API_URL } from "./config.js";
import type { RawCandle, RawMetaAndAssetCtxs, RawPerpDex } from "./raw.js";

export class HyperliquidApiError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: string) {
    super(message);
    this.name = "HyperliquidApiError";
  }
}

export interface HyperliquidInfoClientOptions {
  network?: Network;
  /** Override the base URL, e.g. to go through our own proxy. */
  baseUrl?: string;
  /** Injected for tests. Defaults to global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Retries on 429 and 5xx. */
  retries?: number;
  /** Injected for tests. */
  now?: () => TimestampMs;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Read-only client for the Hyperliquid info endpoint. No keys, no signing. */
export class HyperliquidInfoClient implements MarketDataProvider {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly now: () => TimestampMs;

  constructor(opts: HyperliquidInfoClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? HL_API_URL[opts.network ?? "mainnet"];
    this.fetchFn = opts.fetch ?? ((...a) => fetch(...a));
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.retries = opts.retries ?? 2;
    this.now = opts.now ?? Date.now;
  }

  /** POST /info with the given body. */
  async info<T>(body: Record<string, unknown>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) await sleep(250 * 2 ** (attempt - 1));
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
      try {
        const res = await this.fetchFn(`${this.baseUrl}/info`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ctl.signal,
        });
        const text = await res.text();
        if (res.status === 429 || res.status >= 500) {
          lastError = new HyperliquidApiError(`Hyperliquid ${res.status} for ${String(body.type)}`, res.status, text);
          continue;
        }
        if (!res.ok) throw new HyperliquidApiError(`Hyperliquid ${res.status} for ${String(body.type)}`, res.status, text);
        return JSON.parse(text) as T;
      } catch (err) {
        if (err instanceof HyperliquidApiError && err.status !== undefined && err.status < 500 && err.status !== 429) throw err;
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new HyperliquidApiError(String(lastError));
  }

  async listDexes(): Promise<PerpDex[]> {
    const raw = await this.info<(RawPerpDex | null)[]>({ type: "perpDexs" });
    // Index 0 is null and stands for the main Hyperliquid perp DEX.
    return raw.map((d) => (d === null ? { name: "", fullName: "Hyperliquid" } : { name: d.name, fullName: d.fullName ?? d.name }));
  }

  async getMarkets(dex = ""): Promise<Market[]> {
    const [meta, ctxs] = await this.info<RawMetaAndAssetCtxs>({ type: "metaAndAssetCtxs", dex });
    const time = this.now();
    const out: Market[] = [];
    meta.universe.forEach((asset, i) => {
      const ctx = ctxs[i];
      if (!ctx) return;
      const coin = dex && !asset.name.includes(":") ? `${dex}:${asset.name}` : asset.name;
      const instrument: Instrument = {
        coin,
        symbol: coin.includes(":") ? coin.slice(coin.indexOf(":") + 1) : coin,
        dex,
        assetClass: dex ? "hip3" : "crypto",
        maxLeverage: asset.maxLeverage,
        szDecimals: asset.szDecimals,
        onlyIsolated: asset.onlyIsolated ?? false,
        isDelisted: asset.isDelisted ?? false,
      };
      out.push({ instrument, snapshot: toSnapshot(coin, ctx, time, asset.szDecimals) });
    });
    return out;
  }

  async getAllMarkets(): Promise<Market[]> {
    const dexes = await this.listDexes();
    const results = await Promise.allSettled(dexes.map((d) => this.getMarkets(d.name)));
    const main = results[0];
    if (main?.status === "rejected") throw main.reason;
    return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  }

  async getCandles(coin: string, interval: CandleInterval, startTime: TimestampMs, endTime?: TimestampMs): Promise<Candle[]> {
    const raw = await this.info<RawCandle[]>({
      type: "candleSnapshot",
      req: { coin, interval, startTime, endTime: endTime ?? this.now() },
    });
    return raw.map((c) => ({
      openTime: c.t, closeTime: c.T, open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v, trades: c.n,
    }));
  }
}

function toSnapshot(coin: string, ctx: RawMetaAndAssetCtxs[1][number], time: TimestampMs, szDecimals: number): MarketSnapshot {
  return {
    coin,
    markPx: ctx.markPx,
    midPx: ctx.midPx ?? null,
    oraclePx: ctx.oraclePx,
    prevDayPx: ctx.prevDayPx,
    change24hPct: changePct(ctx.markPx, ctx.prevDayPx),
    dayNtlVlm: ctx.dayNtlVlm,
    // The API can send float noise such as "4715449.2400000002"; OI is in coin units, so round to the size precision.
    openInterest: new Decimal(ctx.openInterest).toDecimalPlaces(szDecimals).toString(),
    fundingHourly: ctx.funding,
    premium: ctx.premium ?? null,
    time,
  };
}

/** (mark − prev) / prev × 100, exact decimal, 4 decimals. "0" when prev is 0. */
export function changePct(mark: string, prev: string): string {
  const p = new Decimal(prev);
  if (p.isZero()) return "0";
  return new Decimal(mark).minus(p).div(p).times(100).toDecimalPlaces(4).toString();
}

/** Start time that returns roughly `count` candles of the given interval ending now. */
export function startTimeFor(interval: CandleInterval, count: number, now: TimestampMs = Date.now()): TimestampMs {
  return now - count * INTERVAL_MS[interval];
}

export const INTERVAL_MS: Record<CandleInterval, number> = {
  "1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000,
  "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "8h": 28_800_000, "12h": 43_200_000,
  "1d": 86_400_000, "3d": 259_200_000, "1w": 604_800_000, "1M": 2_592_000_000,
};
