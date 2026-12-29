import type { Server } from "node:http";
import { Inject, Injectable, Logger, type BeforeApplicationShutdown } from "@nestjs/common";
import type { Market, WsClientMessage, WsServerMessage } from "@glance/shared";
import { WebSocket, WebSocketServer } from "ws";
import { AlgoService } from "../algo/algo.service.js";
import { AuthService } from "../auth/auth.service.js";
import { CONFIG, type Config } from "../config.js";
import { Events } from "../events.js";
import { MarketService } from "../market/market.service.js";
import { TradingService } from "../trading/trading.service.js";

interface Client { userId?: string; token?: string; alive: boolean }

const HEARTBEAT_MS = 30_000, POSITIONS_MS = 2_000, MAX_BUFFERED = 1_000_000;

/**
 * WebSocket at /ws. Everyone gets prices; after {type:"auth", token} a client also gets its own positions,
 * algo state and new log entries. The token goes in a message, not in the URL, so it never lands in access logs.
 */
@Injectable()
export class RealtimeService implements BeforeApplicationShutdown {
  private readonly log = new Logger(RealtimeService.name);
  private readonly clients = new Map<WebSocket, Client>();
  private readonly sent = new Map<string, string>();
  private readonly timers: NodeJS.Timeout[] = [];
  private wss?: WebSocketServer;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(Events) private readonly events: Events,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MarketService) private readonly market: MarketService,
    @Inject(TradingService) private readonly trading: TradingService,
    @Inject(AlgoService) private readonly algo: AlgoService,
  ) {}

  attach(server: Server) {
    this.wss = new WebSocketServer({
      server, path: "/ws", maxPayload: 4096,
      // Browsers always send Origin; other clients have none.
      verifyClient: ({ origin }: { origin?: string }) => !origin || this.config.WEB_ORIGINS.includes(origin),
    });
    this.wss.on("connection", (ws) => {
      this.clients.set(ws, { alive: true });
      ws.on("pong", () => { this.clients.get(ws)!.alive = true; });
      ws.on("close", () => this.clients.delete(ws));
      ws.on("error", () => ws.terminate());
      ws.on("message", (raw) => void this.receive(ws, String(raw)).catch((err: Error) => this.log.error(`WebSocket message failed: ${err.message}`)));
      send(ws, prices(this.market.list()));
    });

    this.events.on("markets", (ms) => {
      const changed = ms.filter((m) => !m.instrument.isDelisted && this.sent.get(m.instrument.coin) !== m.snapshot.markPx);
      for (const m of changed) this.sent.set(m.instrument.coin, m.snapshot.markPx);
      if (changed.length) for (const ws of this.clients.keys()) send(ws, prices(changed));
    });
    this.events.on("ledger", (userId, entry) => this.toUser(userId, { type: "ledger", entry }));
    this.events.on("account", (userId) => this.pushUser(userId, "positions"));
    this.events.on("algo", (userId) => this.pushUser(userId, "algo"));

    this.timers.push(setInterval(() => {
      for (const [ws, c] of this.clients) {
        if (!c.alive) { ws.terminate(); continue; }
        c.alive = false;
        ws.ping();
        // Logging out or an expired session also ends the live feed.
        if (c.token) void this.auth.session(c.token).then((u) => { if (!u) ws.close(4401, "session ended"); }, () => undefined);
      }
    }, HEARTBEAT_MS));
    // Live P&L.
    this.timers.push(setInterval(() => {
      for (const id of new Set([...this.clients.values()].flatMap((c) => c.userId ?? []))) this.pushUser(id, "positions");
    }, POSITIONS_MS));
  }

  /** Before, not on: the HTTP server closes in between and would wait for these sockets forever. */
  beforeApplicationShutdown() {
    this.timers.forEach(clearInterval);
    this.wss?.close();
    for (const ws of this.clients.keys()) {
      ws.close(1001, "restarting");
      setTimeout(() => ws.terminate(), 1000).unref(); // clients that do not answer
    }
  }

  private async receive(ws: WebSocket, raw: string) {
    let m: WsClientMessage;
    try { m = JSON.parse(raw) as WsClientMessage; } catch { return send(ws, { type: "error", message: "invalid JSON" }); }
    if (m?.type === "ping") return send(ws, { type: "pong" });
    if (m?.type !== "auth" || typeof m.token !== "string") return send(ws, { type: "error", message: "unknown message" });
    const user = await this.auth.session(m.token), client = this.clients.get(ws);
    if (!user) return ws.close(4401, "invalid session");
    if (!client) return;
    Object.assign(client, { userId: user.id, token: m.token });
    send(ws, { type: "authenticated", address: user.address });
    this.pushUser(user.id, "positions");
    this.pushUser(user.id, "algo");
  }

  private pushUser(userId: string, what: "positions" | "algo") {
    if (![...this.clients.values()].some((c) => c.userId === userId)) return;
    const message = what === "algo"
      ? this.algo.state(userId).then((state): WsServerMessage => ({ type: "algo", state }))
      : Promise.all([this.trading.account(userId), this.trading.positions(userId, "open")]).then(([account, positions]): WsServerMessage => ({ type: "positions", account, positions }));
    message.then((msg) => this.toUser(userId, msg), (err: Error) => this.log.error(`Live update failed: ${err.message}`));
  }

  private toUser(userId: string, message: WsServerMessage) {
    for (const [ws, c] of this.clients) if (c.userId === userId) send(ws, message);
  }
}

const prices = (ms: Market[]): WsServerMessage => ({
  type: "prices", time: Date.now(),
  markets: ms.map(({ snapshot: s }) => ({ coin: s.coin, markPx: s.markPx, change24hPct: s.change24hPct, fundingHourly: s.fundingHourly })),
});

function send(ws: WebSocket, message: WsServerMessage) {
  // A client that cannot keep up misses updates instead of filling the server's memory.
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_BUFFERED) ws.send(JSON.stringify(message));
}
