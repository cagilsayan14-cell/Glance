/**
 * Shared GLANCE domain types: the contract between the data layer, the API and the UI.
 * Formulas and terms are defined in docs/domain.md.
 *
 * Money, prices and sizes are decimal strings exactly as the exchange sends them
 * ("97180.5", "0.0000052"). Never convert them to binary floats for risk, sizing or P&L.
 */

/** A decimal number kept as a string to avoid floating-point rounding. */
export type Decimal = string;

/** Unix time in milliseconds. */
export type TimestampMs = number;

export type Network = "mainnet" | "testnet";

export type AssetClass = "crypto" | "hip3";

export type CandleInterval =
  | "1m" | "3m" | "5m" | "15m" | "30m"
  | "1h" | "2h" | "4h" | "8h" | "12h"
  | "1d" | "3d" | "1w" | "1M";

/** A perp DEX on Hyperliquid: the main one (name "") or a HIP-3 builder-deployed one. */
export interface PerpDex {
  /** "" for the main Hyperliquid perp DEX, otherwise the HIP-3 DEX name, e.g. "xyz". */
  name: string;
  /** Human-readable name if the exchange provides one. */
  fullName: string;
}

/** A tradable perpetual market. Rules come from the exchange, never hard-coded. */
export interface Instrument {
  /** Exchange coin id used in every request, e.g. "BTC" or "xyz:NVDA". */
  coin: string;
  /** Display symbol without the DEX prefix, e.g. "NVDA". */
  symbol: string;
  /** "" for the main DEX. */
  dex: string;
  assetClass: AssetClass;
  /** Highest leverage the exchange allows for this market. */
  maxLeverage: number;
  /** Number of decimals allowed in an order size. */
  szDecimals: number;
  /** True if the market only allows isolated margin. */
  onlyIsolated: boolean;
  /** True if the market is delisted and must not be traded. */
  isDelisted: boolean;
}

/** Live market state for one instrument. */
export interface MarketSnapshot {
  coin: string;
  markPx: Decimal;
  midPx: Decimal | null;
  oraclePx: Decimal;
  prevDayPx: Decimal;
  /** Percentage change over 24h, computed from markPx and prevDayPx (e.g. "1.25" = +1.25%). */
  change24hPct: Decimal;
  /** 24h notional volume in USDC. */
  dayNtlVlm: Decimal;
  /** Open interest in coin units. */
  openInterest: Decimal;
  /** Current funding rate per hour (Hyperliquid pays funding hourly). */
  fundingHourly: Decimal;
  premium: Decimal | null;
  /** When this snapshot was taken. */
  time: TimestampMs;
}

export interface Market {
  instrument: Instrument;
  snapshot: MarketSnapshot;
}

export interface Candle {
  /** Open time. */
  openTime: TimestampMs;
  /** Close time. */
  closeTime: TimestampMs;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  /** Volume in coin units. */
  volume: Decimal;
  /** Number of trades. */
  trades: number;
}

/** Where market data comes from. Hyperliquid is the first implementation. */
export interface MarketDataProvider {
  listDexes(): Promise<PerpDex[]>;
  /** Markets of one DEX ("" = main). */
  getMarkets(dex?: string): Promise<Market[]>;
  /** Markets of the main DEX and every HIP-3 DEX. A failing HIP-3 DEX is skipped, not fatal. */
  getAllMarkets(): Promise<Market[]>;
  getCandles(coin: string, interval: CandleInterval, startTime: TimestampMs, endTime?: TimestampMs): Promise<Candle[]>;
}

export * from "./trading.js";
