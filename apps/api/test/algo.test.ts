import pg from "pg";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boot, FakeExchange, newDatabase, until } from "./harness.js";

let api: Awaited<ReturnType<typeof boot>>, db: pg.Client, url: string, exchange: FakeExchange;
// EMA20 of the fake candles is about 1095.25, so 1096 is a pullback entry with a full score.
const manual = { pairs: ["BTC", "ETH"], horizon: "swing", minRr: "2", riskPct: "1", maxOpenRiskPct: "3", maxPositions: 1, maxLeverage: 5, stopAtr: "1.5", minScore: 75 };

beforeEach(async () => {
  url = await newDatabase();
  exchange = new FakeExchange();
  exchange.marks = { BTC: "1096", ETH: "1096", SOL: "1096" };
  api = await boot(url, exchange);
  db = new pg.Client({ connectionString: url });
  await db.connect();
  await until(async () => (await api.request("GET", "/markets")).body.length === 3);
});
afterEach(async () => { await db.end(); await api.app.close(); });

const start = async () => {
  const u = await api.signIn();
  await u.call("PUT", "/plans/manual", manual);
  expect((await u.call("POST", "/algo/start", { profile: "manual" })).body.status).toBe("running");
  return u;
};
const kinds = async (u: Awaited<ReturnType<typeof start>>) => (await u.call("GET", "/ledger")).body.map((e: { kind: string }) => e.kind);

describe("shutdown", () => {
  it("does not wait for connected clients", async () => {
    const ws = new WebSocket(api.base.replace("http", "ws") + "/ws"), closed = new Promise((r) => ws.on("close", r));
    await new Promise((r) => ws.on("open", r));
    const started = Date.now();
    await api.app.close();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await closed).toBe(1001);
    api = await boot(url, exchange);
  });
});

describe("algo", () => {
  it("opens the best setup, respects the position limit, and keeps running through a restart", async () => {
    const u = await start();
    const open = await until(async () => { const r = (await u.call("GET", "/positions?status=open")).body; return r.length > 0 && r; });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ mode: "algo", side: "long", score: 100 });
    expect((await u.call("POST", "/algo/start", { profile: "low" })).body.code).toBe("already_running");

    await api.app.close();
    api = await boot(url, exchange);
    const again = (m: string, p: string) => api.request(m, p, undefined, u.token);
    expect((await again("GET", "/algo")).body.status).toBe("running");
    await until(async () => (await again("GET", "/algo")).body.lastScanAt); // scanning again without any user action
    await api.setMark(open[0].coin, open[0].stop); // and still protecting the old position
    await until(async () => (await again("GET", "/positions?status=closed")).body[0]?.closeReason === "stop");
    expect((await again("POST", "/algo/stop")).body.status).toBe("stopped");
    expect((await again("GET", "/ledger/verify")).body.ok).toBe(true);
  });

  it("halts when the decision log was edited, and nothing trades on it any more", async () => {
    const u = await start();
    await until(async () => (await u.call("GET", "/positions?status=open")).body.length === 1);
    await u.call("POST", "/algo/stop");
    await db.query("UPDATE ledger SET payload = replace(payload, '\"score\":100', '\"score\":10') WHERE payload LIKE '%\"kind\":\"fill\"%'");
    expect((await u.call("GET", "/ledger/verify")).body.ok).toBe(false);
    expect((await u.call("POST", "/algo/start", { profile: "manual" })).body.code).toBe("chain_broken");
    // An algo that was already running halts at its next check.
    await db.query("UPDATE algo_runs SET status = 'running', run_id = gen_random_uuid()");
    const s = await until(async () => { const r = (await u.call("GET", "/algo")).body; return r.status === "halted" && r; });
    expect(s.haltReason).toBe("chain_broken");
  });

  it("halts after 3 exchange errors but still closes positions once prices return", async () => {
    const u = await start();
    const [open] = await until(async () => { const r = (await u.call("GET", "/positions?status=open")).body; return r.length > 0 && r; });
    exchange.down = true;
    for (let i = 0; i < 3; i++) await api.setMark(open.coin, "1096");
    expect((await api.request("GET", "/health")).body).toMatchObject({ status: "degraded", database: true });
    await db.query("UPDATE algo_runs SET run_id = gen_random_uuid()"); // scan now instead of in 20 s
    await until(async () => (await u.call("GET", "/algo")).body.status === "halted");
    expect((await kinds(u))[0]).toBe("algo_halt");
    exchange.down = false;
    await api.setMark(open.coin, "1000");
    await until(async () => (await u.call("GET", "/positions?status=closed")).body.length === 1);
  });
});
