import type { WsServerMessage } from "@glance/shared";
import pg from "pg";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { TrackerService } from "../src/trading/tracker.service.js";
import { boot, FakeExchange, newDatabase, ORIGIN, until } from "./harness.js";

let api: Awaited<ReturnType<typeof boot>>, db: pg.Client;
const exchange = new FakeExchange();
const plan = (over: object = {}) => ({
  pairs: ["BTC", "ETH", "SOL"], horizon: "swing", minRr: "2", riskPct: "1", maxOpenRiskPct: "3", maxPositions: 3, maxLeverage: 5, stopAtr: "1.5", minScore: 0, ...over,
});

beforeAll(async () => {
  const url = await newDatabase();
  api = await boot(url, exchange);
  db = new pg.Client({ connectionString: url });
  await db.connect();
  await until(async () => (await api.request("GET", "/markets")).body.length === 3);
});
afterAll(async () => { await db?.end(); await api?.app.close(); });

describe("auth", () => {
  it("signs in with a wallet and rejects requests without a session", async () => {
    const u = await api.signIn();
    expect((await u.call("GET", "/auth/me")).body).toEqual({ address: u.address });
    for (const path of ["/auth/me", "/account", "/positions", "/ledger", "/algo", "/plans"]) expect((await api.request("GET", path)).status).toBe(401);
    await u.call("POST", "/auth/logout");
    expect((await u.call("GET", "/auth/me")).status).toBe(401);
  });

  it("accepts a signature once, only for our own site and only from the named address", async () => {
    const u = await api.signIn();
    expect((await api.request("POST", "/auth/verify", { message: u.message, signature: u.signature })).status).toBe(401);
    const a = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey());
    const attempt = async (domain: string, uri: string, signer = a) => {
      const { body: { nonce } } = await api.request("POST", "/auth/nonce");
      const message = createSiweMessage({ address: a.address, chainId: 1, domain, uri, version: "1", nonce });
      return (await api.request("POST", "/auth/verify", { message, signature: await signer.signMessage({ message }) })).status;
    };
    expect(await attempt("evil.example", "https://evil.example")).toBe(401);
    expect(await attempt(new URL(ORIGIN).host, "https://evil.example")).toBe(401);
    expect(await attempt(new URL(ORIGIN).host, ORIGIN, other)).toBe(401);
    expect(await attempt(new URL(ORIGIN).host, ORIGIN)).toBe(200);
  });
});

describe("assistant", () => {
  it("goes from proposal to approval, target and a verified log", async () => {
    await api.setMark("BTC", "1100");
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    expect(p).toMatchObject({ status: "pending", source: "rules", order: { side: "long", leverage: 5 } });
    const pos = (await u.call("POST", `/assistant/proposals/${p.id}/approve`)).body;
    expect(pos).toMatchObject({ status: "open", mode: "assistant", entryPrice: "1100.55" }); // 1100 plus 0.05% slippage
    expect((await u.call("GET", "/account")).body).toMatchObject({ openPositions: 1, openRisk: pos.risk });

    await api.setMark("BTC", p.order.target);
    await until(async () => (await u.call("GET", "/positions?status=open")).body.length === 0);
    const closed = (await u.call("GET", "/positions?status=closed")).body[0], { balance } = (await u.call("GET", "/account")).body;
    expect(closed).toMatchObject({ closeReason: "target", exitPrice: p.order.target });
    expect(+closed.realizedPnl).toBeGreaterThan(150); // about 2R of a 100 USDC risk, less fees
    expect(+balance).toBeCloseTo(10_000 + +closed.realizedPnl, 6);
    expect((await u.call("GET", "/ledger")).body.map((e: { kind: string }) => e.kind)).toEqual(["close", "fill", "approval", "proposal"]);
    expect((await u.call("GET", "/ledger/verify")).body).toMatchObject({ ok: true, entries: 4 });
  });

  it("loses at most R at a stop hit without a gap", async () => {
    await api.setMark("BTC", "1100");
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    await u.call("POST", `/assistant/proposals/${p.id}/approve`);
    await api.setMark("BTC", p.order.stop);
    const closed = await until(async () => (await u.call("GET", "/positions?status=closed")).body[0]);
    expect(closed.closeReason).toBe("stop");
    // Exit slippage is not part of R in domain.md, so allow for it.
    expect(+closed.realizedPnl).toBeLessThan(-95);
    expect(+closed.realizedPnl).toBeGreaterThan(-100 - +p.order.notional * 0.0006);
  });

  it("fills once when approved twice at the same time", async () => {
    await api.setMark("BTC", "1100");
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    const rs = await Promise.all([1, 2, 3].map(() => u.call("POST", `/assistant/proposals/${p.id}/approve`)));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await u.call("GET", "/positions")).body.length).toBe(1);
  });

  it("holds the position limit when two different proposals are approved at the same time", async () => {
    await api.setMark("BTC", "1100");
    const u = await api.signIn();
    expect((await u.call("PUT", "/plans/assistant", plan({ maxPositions: 1 }))).status).toBe(200);
    const [a, b] = await Promise.all(["BTC", "ETH"].map(async (coin) => (await u.call("POST", "/assistant/proposals", { coin })).body));
    const rs = await Promise.all([a, b].map((p) => u.call("POST", `/assistant/proposals/${p.id}/approve`)));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = rs.find((r) => r.status === 409)!.body;
    expect(lost.code).toBe("risk_gate_rejected");
    expect(lost.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { id: string }) => c.id)).toContain("positions");
    expect((await u.call("GET", "/ledger/verify")).body.ok).toBe(true);
  });

  it("does not fill after the price moved away; adjusting makes a new proposal to approve", async () => {
    await api.setMark("BTC", "1100");
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    await api.setMark("BTC", "1103");
    expect((await u.call("POST", `/assistant/proposals/${p.id}/approve`)).body.code).toBe("price_moved");
    const again = (await u.call("PATCH", `/assistant/proposals/${p.id}`, { rr: "3", leverage: 2 })).body;
    expect(again).toMatchObject({ status: "pending", order: { stop: p.order.stop, leverage: 2 } });
    expect(+again.order.rr).toBeGreaterThanOrEqual(3);
    expect((await u.call("POST", `/assistant/proposals/${p.id}/approve`)).status).toBe(200);
    expect((await u.call("POST", "/account/reset", { balance: "500" })).body.code).toBe("positions_open");
  });

  it("can be refreshed without choices after the price moved, and logs every step", async () => {
    await api.setMark("BTC", "1100");
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    await api.setMark("BTC", "1102");
    expect((await u.call("POST", `/assistant/proposals/${p.id}/approve`)).body.code).toBe("price_moved");
    const again = (await u.call("PATCH", `/assistant/proposals/${p.id}`, {})).body;
    expect(again.status).toBe("pending");
    expect((await u.call("POST", `/assistant/proposals/${p.id}/approve`)).status).toBe(200);
    const second = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    expect((await u.call("POST", `/assistant/proposals/${second.id}/approve`)).body.code).toBe("position_exists");
    expect((await u.call("GET", "/ledger")).body.map((e: { kind: string }) => e.kind).reverse())
      .toEqual(["proposal", "rejection", "proposal", "approval", "fill", "proposal", "rejection"]);
  });

  it("blocks a proposal that breaks the plan and refuses to approve it", async () => {
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "BTC" })).body;
    const low = (await u.call("PATCH", `/assistant/proposals/${p.id}`, { rr: "1" })).body;
    expect(low.status).toBe("blocked");
    expect((await u.call("POST", `/assistant/proposals/${p.id}/approve`)).status).toBe(409);
  });

  it("keeps users apart", async () => {
    const a = await api.signIn(), b = await api.signIn();
    const p = (await a.call("POST", "/assistant/proposals", { coin: "ETH" })).body;
    for (const path of ["approve", "cancel"]) expect((await b.call("POST", `/assistant/proposals/${p.id}/${path}`)).status).toBe(404);
    const pos = (await a.call("POST", `/assistant/proposals/${p.id}/approve`)).body;
    expect((await b.call("POST", `/positions/${pos.id}/close`)).status).toBe(404);
    expect((await b.call("GET", "/positions")).body).toEqual([]);
    expect((await a.call("POST", `/positions/${pos.id}/close`)).body).toMatchObject({ status: "closed", closeReason: "manual" });
    expect((await a.call("POST", `/positions/${pos.id}/close`)).status).toBe(409);
  });

  it("validates plans", async () => {
    const u = await api.signIn();
    for (const bad of [{ riskPct: "abc" }, { riskPct: "101" }, { maxLeverage: 2.5 }, { extra: 1 }]) expect((await u.call("PUT", "/plans/assistant", plan(bad))).status).toBe(400);
    expect((await u.call("PUT", "/plans/assistant", plan({ pairs: ["NOPE"] }))).body.code).toBe("unknown_market");
    expect((await u.call("PUT", "/plans/nope", plan())).status).toBe(400);
  });
});

describe("funding", () => {
  it("charges each hour once, even when the job runs twice", async () => {
    await api.setMark("ETH", "1100");
    const u = await api.signIn(), p = (await u.call("POST", "/assistant/proposals", { coin: "ETH" })).body;
    const pos = (await u.call("POST", `/assistant/proposals/${p.id}/approve`)).body, before = +(await u.call("GET", "/account")).body.balance;
    const hour = 3_600_000, now = Math.floor(Date.now() / hour) * hour;
    await db.query("UPDATE positions SET funded_until = $2 WHERE id = $1", [pos.id, new Date(now - 2 * hour)]);
    exchange.funding = [now - hour, now].map((t) => ({ fundingRate: "0.0001", time: t + 37 }));
    const tracker = api.app.get(TrackerService);
    await until(async () => { await tracker.applyFunding(); return (await u.call("GET", "/positions?status=open")).body[0].funding !== "0"; });
    await Promise.all([tracker.applyFunding(), tracker.applyFunding()]);
    const expected = -2 * 0.0001 * 1100 * +pos.size; // longs pay a positive rate
    expect(+(await u.call("GET", "/positions?status=open")).body[0].funding).toBeCloseTo(expected, 6);
    expect(+(await u.call("GET", "/account")).body.balance).toBeCloseTo(before + expected, 6);
    expect((await db.query("SELECT 1 FROM funding_payments WHERE position_id = $1", [pos.id])).rowCount).toBe(2);
  });
});

describe("websocket", () => {
  it("streams prices to everyone and account events only after auth", async () => {
    const u = await api.signIn(), seen: WsServerMessage[] = [], ws = new WebSocket(api.base.replace("http", "ws") + "/ws");
    ws.on("message", (m) => seen.push(JSON.parse(String(m)) as WsServerMessage));
    await until(async () => seen.some((m) => m.type === "prices"));
    expect(seen.every((m) => m.type === "prices")).toBe(true);
    ws.send(JSON.stringify({ type: "auth", token: u.token }));
    await until(async () => seen.some((m) => m.type === "positions"));
    await u.call("POST", "/assistant/proposals", { coin: "SOL" });
    await until(async () => seen.some((m) => m.type === "ledger" && m.entry.coin === "SOL"));
    ws.close();
  });
  it("refuses other sites", async () => {
    const ws = new WebSocket(api.base.replace("http", "ws") + "/ws", { origin: "https://evil.example" });
    await expect(new Promise((_, no) => ws.on("error", no))).rejects.toThrow("401");
  });
});
