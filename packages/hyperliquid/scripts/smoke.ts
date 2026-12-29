/**
 * Live check against the real Hyperliquid API (read-only, no keys).
 * Run from the repo root: pnpm hl:smoke   (add "testnet" to check the testnet API)
 */
import { HyperliquidInfoClient, startTimeFor } from "../src/index.js";

const network = process.argv[2] === "testnet" ? "testnet" : "mainnet";
const hl = new HyperliquidInfoClient({ network });

const dexes = await hl.listDexes();
console.log(`[${network}] perp DEXes: ${dexes.map((d) => d.name || "(main)").join(", ")}`);

const markets = await hl.getAllMarkets();
const live = markets.filter((m) => !m.instrument.isDelisted);
console.log(`markets: ${markets.length} (${live.length} live), HIP-3: ${live.filter((m) => m.instrument.assetClass === "hip3").length}`);

const show = (coin: string) => {
  const m = markets.find((x) => x.instrument.coin === coin);
  if (!m) return console.log(`  ${coin}: not found`);
  const s = m.snapshot;
  console.log(`  ${coin.padEnd(12)} mark ${s.markPx.padStart(12)}  24h ${s.change24hPct}%  funding/h ${s.fundingHourly}  OI ${s.openInterest}  maxLev ${m.instrument.maxLeverage}x`);
};
["BTC", "ETH", "SOL"].forEach(show);
live.filter((m) => m.instrument.assetClass === "hip3").slice(0, 6).forEach((m) => show(m.instrument.coin));

const candles = await hl.getCandles("BTC", "1h", startTimeFor("1h", 24));
const last = candles.at(-1);
console.log(`BTC 1h candles: ${candles.length}, last close ${last?.close} at ${last ? new Date(last.openTime).toISOString() : "-"}`);

const hip3 = live.find((m) => m.instrument.assetClass === "hip3");
if (hip3) {
  const c = await hl.getCandles(hip3.instrument.coin, "1h", startTimeFor("1h", 24));
  console.log(`${hip3.instrument.coin} 1h candles: ${c.length}`);
}
