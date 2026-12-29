/**
 * End-to-end check against a running local API with live market data and a throwaway wallet:
 * sign in → proposal → approve → close → start and stop the algo → verify the log.
 * Run: pnpm api:smoke [http://localhost:3001]
 */
import type { AlgoState, LedgerVerification, Position, Proposal } from "@glance/shared";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";

const base = process.argv[2] ?? "http://localhost:3001", origin = process.env.SMOKE_ORIGIN ?? "http://localhost:5173";
let token = "";
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(base + path, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return JSON.parse(text) as T;
}

console.log("health", JSON.stringify(await call("GET", "/health")));
const wallet = privateKeyToAccount(generatePrivateKey());
const { nonce } = await call<{ nonce: string }>("POST", "/auth/nonce");
const message = createSiweMessage({ address: wallet.address, chainId: 1, domain: new URL(origin).host, uri: origin, version: "1", nonce });
({ token } = await call<{ token: string }>("POST", "/auth/verify", { message, signature: await wallet.signMessage({ message }) }));
console.log("signed in as", wallet.address);

const p = await call<Proposal>("POST", "/assistant/proposals", { coin: "BTC" });
console.log("proposal", p.status, p.source, p.order);
console.log("gate", p.checks.map((c) => `${c.ok ? "✓" : "✕"} ${c.id} ${c.value} / ${c.limit}`).join("\n     "));
if (p.status === "pending") {
  // The price may move past the entry between the two calls; then refresh the proposal, as the UI does.
  let pos: Position | undefined;
  for (let i = 0; i < 5 && !pos; i++) {
    pos = await call<Position>("POST", `/assistant/proposals/${p.id}/approve`).catch(async (err: Error) => {
      if (!err.message.includes("price_moved")) throw err;
      await call("PATCH", `/assistant/proposals/${p.id}`, { rr: "2" });
      return undefined;
    });
  }
  if (!pos) throw new Error("Could not fill after 5 tries");
  console.log("opened", pos.coin, pos.side, pos.size, "@", pos.entryPrice, "liq", pos.liquidationPrice);
  const closed = await call<Position>("POST", `/positions/${pos.id}/close`);
  console.log("closed @", closed.exitPrice, "P&L", closed.realizedPnl);
}

await call("POST", "/algo/start", { profile: "medium" });
let algo: AlgoState;
do { await new Promise((r) => setTimeout(r, 1000)); algo = await call<AlgoState>("GET", "/algo"); } while (algo.status === "running" && !algo.lastScanAt);
console.log("algo", algo.status, algo.scores.map((s) => `${s.coin} ${s.side} ${s.points}${s.why ? ` (${s.why.en})` : ""}`).join(", "));
await call("POST", "/algo/stop");
console.log("ledger", await call<LedgerVerification>("GET", "/ledger/verify"));
