import { describe, expect, it } from "vitest";
import { HyperliquidApiError, HyperliquidInfoClient, changePct, startTimeFor } from "../src/index.js";
import perpDexs from "./fixtures/perpDexs.json";
import mainMeta from "./fixtures/metaAndAssetCtxs.main.json";
import xyzMeta from "./fixtures/metaAndAssetCtxs.xyz.json";
import candles from "./fixtures/candleSnapshot.json";

type Body = { type: string; dex?: string; req?: Record<string, unknown> };

/** Fake fetch that answers from fixtures and records request bodies. */
function fakeFetch(handler: (body: Body, call: number) => { status: number; json?: unknown }) {
  const calls: Body[] = [];
  const fn = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    calls.push(body);
    const r = handler(body, calls.length);
    return new Response(r.json === undefined ? "error" : JSON.stringify(r.json), { status: r.status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const fixtures = (body: Body) => {
  if (body.type === "perpDexs") return { status: 200, json: perpDexs };
  if (body.type === "metaAndAssetCtxs") return { status: 200, json: body.dex ? xyzMeta : mainMeta };
  if (body.type === "candleSnapshot") return { status: 200, json: candles };
  return { status: 400 };
};

const client = (fetchFn: typeof fetch) => new HyperliquidInfoClient({ fetch: fetchFn, now: () => 1700010000000, retries: 2 });

describe("listDexes", () => {
  it("maps index 0 (null) to the main DEX", async () => {
    const { fn } = fakeFetch(fixtures);
    expect(await client(fn).listDexes()).toEqual([
      { name: "", fullName: "Hyperliquid" },
      { name: "xyz", fullName: "XYZ" },
    ]);
  });
});

describe("getMarkets", () => {
  it("reads main DEX instruments and live context", async () => {
    const { fn, calls } = fakeFetch(fixtures);
    const markets = await client(fn).getMarkets();
    expect(calls[0]).toEqual({ type: "metaAndAssetCtxs", dex: "" });
    const btc = markets[0]!;
    expect(btc.instrument).toEqual({
      coin: "BTC", symbol: "BTC", dex: "", assetClass: "crypto", maxLeverage: 40, szDecimals: 5, onlyIsolated: false, isDelisted: false,
    });
    expect(btc.snapshot.markPx).toBe("60600.0");
    expect(btc.snapshot.fundingHourly).toBe("0.0000125");
    expect(btc.snapshot.change24hPct).toBe("1");
    expect(markets[1]!.snapshot.change24hPct).toBe("-1");
  });

  it("rounds open interest float noise to the size precision", async () => {
    const noisy = structuredClone(mainMeta) as typeof mainMeta;
    (noisy[1] as { openInterest: string }[])[0]!.openInterest = "4715449.2400000002";
    const { fn } = fakeFetch((b) => (b.type === "metaAndAssetCtxs" ? { status: 200, json: noisy } : fixtures(b)));
    expect((await client(fn).getMarkets())[0]!.snapshot.openInterest).toBe("4715449.24");
  });

  it("keeps delisted flags and handles a zero previous price", async () => {
    const { fn } = fakeFetch(fixtures);
    const old = (await client(fn).getMarkets())[2]!;
    expect(old.instrument.isDelisted).toBe(true);
    expect(old.instrument.onlyIsolated).toBe(true);
    expect(old.snapshot.change24hPct).toBe("0");
    expect(old.snapshot.midPx).toBeNull();
  });

  it("prefixes HIP-3 coins with the DEX name exactly once", async () => {
    const { fn } = fakeFetch(fixtures);
    const markets = await client(fn).getMarkets("xyz");
    expect(markets.map((m) => m.instrument.coin)).toEqual(["xyz:NVDA", "xyz:GOLD"]);
    expect(markets.map((m) => m.instrument.symbol)).toEqual(["NVDA", "GOLD"]);
    expect(markets.every((m) => m.instrument.assetClass === "hip3")).toBe(true);
  });
});

describe("getAllMarkets", () => {
  it("merges the main DEX and HIP-3 DEXes", async () => {
    const { fn } = fakeFetch(fixtures);
    expect((await client(fn).getAllMarkets()).length).toBe(5);
  });

  it("skips a failing HIP-3 DEX instead of failing everything", async () => {
    const { fn } = fakeFetch((b) => (b.type === "metaAndAssetCtxs" && b.dex ? { status: 400 } : fixtures(b)));
    const markets = await client(fn).getAllMarkets();
    expect(markets.map((m) => m.instrument.coin)).toEqual(["BTC", "ETH", "OLD"]);
  });
});

describe("getCandles", () => {
  it("sends the documented request and maps fields", async () => {
    const { fn, calls } = fakeFetch(fixtures);
    const out = await client(fn).getCandles("BTC", "1h", 1700000000000);
    expect(calls[0]).toEqual({ type: "candleSnapshot", req: { coin: "BTC", interval: "1h", startTime: 1700000000000, endTime: 1700010000000 } });
    expect(out[1]).toEqual({ openTime: 1700003600000, closeTime: 1700007199999, open: "60100.0", high: "60650.0", low: "60050.0", close: "60600.0", volume: "98.25", trades: 3900 });
  });
});

describe("errors and retries", () => {
  it("retries on 429 and then succeeds", async () => {
    const { fn, calls } = fakeFetch((b, n) => (n === 1 ? { status: 429 } : fixtures(b)));
    expect((await client(fn).listDexes()).length).toBe(2);
    expect(calls.length).toBe(2);
  });

  it("does not retry a 400 and reports it", async () => {
    const { fn, calls } = fakeFetch(() => ({ status: 400 }));
    await expect(client(fn).listDexes()).rejects.toBeInstanceOf(HyperliquidApiError);
    expect(calls.length).toBe(1);
  });

  it("gives up after the retry budget on repeated 5xx", async () => {
    const { fn, calls } = fakeFetch(() => ({ status: 503 }));
    await expect(client(fn).listDexes()).rejects.toThrow("503");
    expect(calls.length).toBe(3);
  });
});

describe("helpers", () => {
  it("computes exact percentage change", () => {
    expect(changePct("0.0000052", "0.000005")).toBe("4");
    expect(changePct("97180.5", "96000")).toBe("1.2297");
  });
  it("computes a start time for N candles", () => {
    expect(startTimeFor("1h", 200, 1_000_000_000_000)).toBe(1_000_000_000_000 - 200 * 3_600_000);
  });
});
