/** Raw response shapes of the Hyperliquid info endpoint, as documented. Fields we do not use are optional. */

export interface RawPerpDex {
  name: string;
  fullName?: string;
  deployer?: string;
  [key: string]: unknown;
}

export interface RawUniverseAsset {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  onlyIsolated?: boolean;
  isDelisted?: boolean;
  marginTableId?: number;
}

export interface RawMeta {
  universe: RawUniverseAsset[];
  [key: string]: unknown;
}

export interface RawAssetCtx {
  funding: string;
  openInterest: string;
  prevDayPx: string;
  dayNtlVlm: string;
  premium?: string | null;
  oraclePx: string;
  markPx: string;
  midPx?: string | null;
  impactPxs?: string[] | null;
  dayBaseVlm?: string;
}

export type RawMetaAndAssetCtxs = [RawMeta, RawAssetCtx[]];

export interface RawCandle {
  t: number;
  T: number;
  s: string;
  i: string;
  o: string;
  c: string;
  h: string;
  l: string;
  v: string;
  n: number;
}
