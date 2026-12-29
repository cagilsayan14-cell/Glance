import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { HyperliquidInfoClient } from "@glance/hyperliquid";
import type { Candle, Market } from "@glance/shared";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { inject } from "vitest";
import { createApp } from "../src/app.js";
import type { ProposalProvider } from "../src/assistant/provider.js";
import { loadConfig } from "../src/config.js";
import { MarketService } from "../src/market/market.service.js";

export const ORIGIN = "http://localhost:5173";

/** Hyperliquid stand-in: a steady up-trend whose mark price the test controls. */
export class FakeExchange {
  marks: Record<string, string> = { BTC: "1100", ETH: "1100", SOL: "1100" };
  down = false;
  funding: { fundingRate: string; time: number }[] = [];

  async listDexes() { return [{ name: "", fullName: "Hyperliquid" }]; }
  async getMarkets(): Promise<Market[]> {
    if (this.down) throw new Error("exchange down");
    return Object.entries(this.marks).map(([coin, markPx]) => ({
      instrument: { coin, symbol: coin, dex: "", assetClass: "crypto", maxLeverage: 40, szDecimals: 5, onlyIsolated: false, isDelisted: false },
      snapshot: { coin, markPx, midPx: markPx, oraclePx: markPx, prevDayPx: "1000", change24hPct: "10", dayNtlVlm: "1000", openInterest: "1", fundingHourly: "0", premium: null, time: Date.now() },
    }));
  }
  async getCandles(): Promise<Candle[]> {
    if (this.down) throw new Error("exchange down");
    const hour = 3_600_000, first = Math.floor(Date.now() / hour) * hour - 199 * hour;
    return Array.from({ length: 200 }, (_, i) => {
      const open = 1000 + i / 2;
      return { openTime: first + i * hour, closeTime: first + (i + 1) * hour - 1, open: `${open}`, close: `${open + 0.5}`, high: `${open + 2.5}`, low: `${open - 2}`, volume: "1", trades: 1 };
    });
  }
  async info() { return this.funding; }
}

export async function newDatabase(): Promise<string> {
  const url = new URL(inject("databaseUrl")), name = `t_${Math.trunc(performance.timeOrigin)}_${process.pid}_${counter++}`;
  const c = new pg.Client({ connectionString: url.href });
  await c.connect();
  await c.query(`CREATE DATABASE ${name}`);
  await c.end();
  url.pathname = `/${name}`;
  return url.href;
}
let counter = 0;

export async function boot(databaseUrl: string, exchange: FakeExchange, proposals?: ProposalProvider) {
  const config = loadConfig({ NODE_ENV: "test", PORT: "0", DATABASE_URL: databaseUrl });
  const app: NestExpressApplication = await createApp(config, fileURLToPath(new URL("../../../db/migrations", import.meta.url)), {
    hyperliquid: exchange as unknown as HyperliquidInfoClient, ...(proposals ? { proposals } : {}),
  });
  const { port } = app.getHttpServer().address() as AddressInfo, base = `http://localhost:${port}`;
  const request = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
  };
  const market = app.get(MarketService);
  return {
    app, base, request,
    /** Move the price and let the API see it at once. */
    setMark: async (coin: string, px: string) => {
      exchange.marks[coin] = px;
      await (market as unknown as { refresh(dex: string): Promise<void> }).refresh("");
    },
    signIn: async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      const { body: { nonce } } = await request("POST", "/auth/nonce");
      const message = createSiweMessage({ address: account.address, chainId: 1, domain: new URL(ORIGIN).host, uri: ORIGIN, version: "1", nonce });
      const signature = await account.signMessage({ message });
      const { body } = await request("POST", "/auth/verify", { message, signature });
      const token = body.token as string;
      return { token, address: account.address.toLowerCase(), message, signature, call: (m: string, p: string, b?: unknown) => request(m, p, b, token) };
    },
  };
}

export const until = async <T>(fn: () => Promise<T | false | null | undefined>, ms = 12_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Timed out waiting for a condition");
};
