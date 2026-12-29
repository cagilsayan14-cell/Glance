import type Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_SETTINGS } from "@glance/core";
import { describe, expect, it } from "vitest";
import { AgentError, ClaudeProvider } from "../src/assistant/provider.js";
import { loadConfig } from "../src/config.js";
import { WeightLimiter } from "../src/market/limiter.js";
import { BUDGET, candleWeight } from "../src/market/market.service.js";
import { FakeExchange } from "./harness.js";

describe("config", () => {
  it("cannot be pointed at mainnet orders", () => {
    expect(loadConfig({}).HL_EXEC_NETWORK).toBe("testnet");
    expect(() => loadConfig({ HL_EXEC_NETWORK: "mainnet" })).toThrow("HL_EXEC_NETWORK");
  });
  it("requires a database in production and treats an empty key as missing", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow("DATABASE_URL");
    expect(loadConfig({ ANTHROPIC_API_KEY: "" }).ANTHROPIC_API_KEY).toBeUndefined();
  });
});

describe("rate limiter", () => {
  it("keeps to the budget, caps candles and frees weight after a minute", () => {
    let t = 0;
    const l = new WeightLimiter(100, () => t);
    l.candleCap = 60;
    expect(l.tryTake(50, "candles")).toBe(0);
    expect(l.tryTake(20, "candles")).toBe(60_000);
    t = 1_000;
    expect(l.tryTake(50)).toBe(0);
    expect(l.tryTake(1)).toBe(59_000);
    t = 60_000;
    expect(l.tryTake(50)).toBe(0);
  });
});

describe("rate budget", () => {
  it.each([0, 1, 3, 9])("with %i HIP-3 DEXes holding positions, candles still load and prices are never late", (hot) => {
    let t = 0;
    const l = new WeightLimiter(BUDGET, () => t), slow = 9 - hot, last = new Map<string, number>();
    l.candleCap = candleWeight(hot, slow);
    const every: [string, number][] = [["main", 5_000], ...Array.from({ length: hot }, (_, i): [string, number] => [`hot${i}`, 15_000]), ...Array.from({ length: slow }, (_, i): [string, number] => [`slow${i}`, 120_000])];
    let candles = 0, oldest = 0;
    for (t = 0; t < 600_000; t += 1_000) {
      while (l.tryTake(25, "candles") === 0) candles++; // endless demand, asked first
      for (const [dex, ms] of every) if (t - (last.get(dex) ?? -ms) >= ms) {
        if (l.tryTake(20) === 0) last.set(dex, t);
        else if (!dex.startsWith("slow")) oldest = Math.max(oldest, t - (last.get(dex) ?? 0));
      }
    }
    expect(candles).toBeGreaterThanOrEqual(20);
    expect(oldest).toBeLessThan(30_000);
  });
});

describe("Claude provider", () => {
  const ask = async (reply: object | Error) => {
    const ex = new FakeExchange(), candles = await ex.getCandles(), [market] = await ex.getMarkets(), sent: { messages: { content: string }[] }[] = [];
    const client = { beta: { messages: { parse: async (body: (typeof sent)[0]) => { sent.push(body); if (reply instanceof Error) throw reply; return reply; } } } };
    const p = new ClaudeProvider(client as unknown as Anthropic, "claude-opus-5-6");
    return { sent, result: p.suggest({ market: market!, interval: "1h", candles, higher: candles, settings: DEFAULT_SETTINGS.assistant }) };
  };
  const good = { action: "propose", side: "long", stop: "1090", target: "1130", reasons: [{ tr: "a", en: "b" }] };
  const ok = (o: object) => ({ stop_reason: "end_turn", parsed_output: o });

  it("returns only side, stop, target and reasons", async () => {
    const { sent, result } = await ask(ok(good));
    expect(await result).toEqual(good);
    expect(JSON.parse(sent[0]!.messages[0]!.content)).toMatchObject({ coin: "BTC", plan: { minRr: "2" } });
  });
  it("accepts no_trade", async () => {
    expect((await (await ask(ok({ action: "no_trade", side: null, stop: null, target: null, reasons: [] }))).result).action).toBe("no_trade");
  });
  it.each([
    ["a refusal", { stop_reason: "refusal", parsed_output: null }],
    ["a schema failure", { stop_reason: "schema_enforcement_failed", parsed_output: null }],
    ["a cut-off answer", { stop_reason: "max_tokens", parsed_output: good }],
    ["a missing stop", ok({ ...good, stop: null })],
    ["a stop that is not a number", ok({ ...good, stop: "about 1090" })],
    ["a thrown error", new Error("bad json")],
  ])("never turns %s into a trade", async (_, reply) => {
    await expect((await ask(reply)).result).rejects.toBeInstanceOf(AgentError);
  });
});
