import { Inject, Injectable, Logger } from "@nestjs/common";
import { D, gatePassed, HIGHER_INTERVAL, HORIZON_INTERVAL } from "@glance/core";
import type { GateCheck, Horizon, LedgerEntry, LocalizedText, NoTrade, OrderDraft, Position, Proposal, ProposalSource, ProposalStatus } from "@glance/shared";
import { Db, type Queryable } from "../db.js";
import { fail } from "../http.js";
import { MarketService } from "../market/market.service.js";
import { LedgerService } from "../trading/ledger.service.js";
import { PlanService } from "../trading/plan.service.js";
import { orderData, TradingService } from "../trading/trading.service.js";
import { AgentError, PROPOSAL_PROVIDER, type ProposalProvider } from "./provider.js";

interface Row {
  id: string; status: ProposalStatus; source: ProposalSource; horizon: Horizon; order_draft: OrderDraft; checks: GateCheck[];
  reasons: LocalizedText[]; created_at: Date; expires_at: Date;
}
const CANDLE_WAIT_MS = 20_000;
const TTL = "5 minutes";
const COLUMNS = `id, CASE WHEN status IN ('pending', 'blocked') AND expires_at < now() THEN 'expired' ELSE status END AS status,
  source, horizon, order_draft, checks, reasons, created_at, expires_at`;
const MIN_HISTORY = 20;

const view = (r: Row): Proposal => ({
  id: r.id, status: r.status, source: r.source, horizon: r.horizon, order: r.order_draft, checks: r.checks, reasons: r.reasons,
  createdAt: r.created_at.getTime(), expiresAt: r.expires_at.getTime(),
});

/** Assistant mode: suggest, let the user adjust, and send the order only after approval. */
@Injectable()
export class AssistantService {
  private readonly log = new Logger(AssistantService.name);

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MarketService) private readonly market: MarketService,
    @Inject(PlanService) private readonly plans: PlanService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(TradingService) private readonly trading: TradingService,
    @Inject(PROPOSAL_PROVIDER) private readonly provider: ProposalProvider,
  ) {}

  async propose(userId: string, coin: string): Promise<Proposal | NoTrade> {
    const settings = await this.plans.get(userId, "assistant"), market = await this.market.quote(coin);
    const interval = HORIZON_INTERVAL[settings.horizon], { source } = this.provider;
    const [candles, higher] = await Promise.all([this.market.getCandles(coin, interval, CANDLE_WAIT_MS), this.market.getCandles(coin, HIGHER_INTERVAL[interval]!, CANDLE_WAIT_MS)])
      .catch(() => { throw fail(503, "market_data_unavailable", "Candles are not available right now"); });
    if (candles.length < MIN_HISTORY) throw fail(422, "not_enough_history", `Not enough price history for ${coin}`);

    const s = await this.provider.suggest({ market, interval, candles, higher, settings }).catch((err: Error) => {
      if (!(err instanceof AgentError)) throw err;
      this.log.warn(err.message);
      throw fail(503, "agent_unavailable", "The agent could not produce a proposal, try again shortly");
    });
    if (s.action === "no_trade") {
      await this.record((q) => this.ledger.append(q, userId, {
        mode: "assistant", kind: "no_trade", coin, reasons: s.reasons, data: { source },
        title: { tr: `${coin} için işlem önerilmedi`, en: `No trade suggested for ${coin}` },
      }), userId);
      return { status: "no_trade", source, coin, reasons: s.reasons };
    }

    const { order, checks } = await this.trading.draft(userId, { coin, side: s.side, stop: s.stop, target: s.target, settings });
    const passed = gatePassed(checks);
    let row: Row;
    await this.record(async (q) => {
      row = (await q.query<Row>(
        `INSERT INTO proposals (user_id, status, source, horizon, order_draft, checks, reasons, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '${TTL}') RETURNING ${COLUMNS}`,
        [userId, passed ? "pending" : "blocked", source, settings.horizon, JSON.stringify(order), JSON.stringify(checks), JSON.stringify(s.reasons)])).rows[0]!;
      return this.ledger.append(q, userId, {
        mode: "assistant", kind: passed ? "proposal" : "rejection", coin, side: s.side, reasons: s.reasons, checks, data: { ...orderData(order), proposalId: row.id, source },
        title: passed ? { tr: `${coin} ${s.side} önerildi`, en: `${coin} ${s.side} proposed` }
          : { tr: `${coin} ${s.side} önerisi risk kontrolünden geçmedi`, en: `${coin} ${s.side} proposal failed the risk gate` },
      });
    }, userId);
    return view(row!);
  }

  /**
   * Rebuild a proposal at the current price with the same side and stop, e.g. to change R:R or leverage, or
   * after the price moved. The new numbers need a new approval. Without `rr`, a rule-based target moves with the
   * price to keep its R:R; the agent's own target is a price level it chose, so it stays.
   */
  async adjust(userId: string, id: string, change: { rr?: string; leverage?: number }): Promise<Proposal> {
    const p = await this.find(userId, id);
    if (p.status !== "pending" && p.status !== "blocked") throw fail(409, "not_pending", `The proposal is ${p.status}`);
    const settings = await this.plans.get(userId, "assistant"), old = p.order_draft;
    const { order, checks } = await this.trading.draft(userId, {
      coin: old.coin, side: old.side, stop: old.stop, leverage: change.leverage ?? old.leverage, settings,
      ...(change.rr ? { rr: change.rr } : p.source === "rules" ? { rr: D.max(settings.minRr, new D(old.rr).toDecimalPlaces(1, D.ROUND_DOWN)) } : { target: old.target }),
    });
    const passed = gatePassed(checks);
    let row: Row | undefined;
    await this.record(async (q) => {
      row = (await q.query<Row>(
        `UPDATE proposals SET order_draft = $3, checks = $4, status = $5, expires_at = now() + interval '${TTL}'
         WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'blocked') RETURNING ${COLUMNS}`,
        [id, userId, JSON.stringify(order), JSON.stringify(checks), passed ? "pending" : "blocked"])).rows[0];
      if (!row) throw fail(409, "not_pending", "The proposal was already handled");
      const { coin, side } = order;
      return this.ledger.append(q, userId, {
        mode: "assistant", kind: passed ? "proposal" : "rejection", coin, side, reasons: p.reasons, checks, data: { ...orderData(order), proposalId: id, source: p.source },
        title: passed ? { tr: `${coin} ${side} önerisi güncellendi`, en: `${coin} ${side} proposal updated` }
          : { tr: `${coin} ${side} önerisi güncellendi, risk kontrolünden geçmedi`, en: `${coin} ${side} proposal updated and failed the risk gate` },
      });
    }, userId);
    return view(row!);
  }

  /** Send exactly the order the user saw. If it no longer fits the price or the limits, nothing is sent. */
  async approve(userId: string, id: string): Promise<Position> {
    const p = await this.find(userId, id);
    if (p.status !== "pending") throw fail(409, "not_pending", `The proposal is ${p.status}`);
    const settings = await this.plans.get(userId, "assistant"), draft = JSON.stringify(p.order_draft);
    const r = await this.trading.open({ userId, mode: "assistant", order: p.order_draft, settings, reasons: p.reasons, proposalId: id }, async (q) =>
      // Also fails if the proposal was adjusted in another tab after it was read.
      (await q.query("SELECT 1 FROM proposals WHERE id = $1 AND status = 'pending' AND expires_at > now() AND order_draft = $2::jsonb FOR UPDATE", [id, draft])).rowCount === 1);
    switch (r.status) {
      case "filled": return this.trading.position(r.positionId);
      case "rejected": throw fail(409, "risk_gate_rejected", "The order no longer passes the risk gate", { checks: r.checks });
      case "price_moved": throw fail(409, "price_moved", "The price moved past the approved entry; refresh the proposal");
      case "position_exists": throw fail(409, "position_exists", "There is already an open position in this market");
      case "chain_broken": throw fail(409, "chain_broken", "The decision log failed verification, trading is halted");
      case "already_handled": throw fail(409, "not_pending", "The proposal was already handled");
    }
  }

  async cancel(userId: string, id: string): Promise<Proposal> {
    const p = await this.find(userId, id);
    let row: Row | undefined;
    await this.record(async (q) => {
      row = (await q.query<Row>(`UPDATE proposals SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'blocked') RETURNING ${COLUMNS}`, [id, userId])).rows[0];
      if (!row) throw fail(409, "not_pending", `The proposal is ${p.status}`);
      const { coin, side } = row.order_draft;
      return this.ledger.append(q, userId, {
        mode: "assistant", kind: "cancel", coin, side, data: { proposalId: id }, title: { tr: `${coin} ${side} önerisi iptal edildi`, en: `${coin} ${side} proposal cancelled` },
      });
    }, userId);
    return view(row!);
  }

  async list(userId: string): Promise<Proposal[]> {
    return (await this.db.query<Row>(`SELECT ${COLUMNS} FROM proposals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [userId])).rows.map(view);
  }

  private async find(userId: string, id: string): Promise<Row> {
    const { rows: [p] } = await this.db.query<Row>(`SELECT ${COLUMNS} FROM proposals WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!p) throw fail(404, "not_found", "Proposal not found");
    return p;
  }

  private async record(fn: (q: Queryable) => Promise<LedgerEntry>, userId: string) {
    const entry = await this.db.tx(async (q) => {
      await this.trading.lock(q, userId);
      return fn(q);
    });
    this.trading.publish(userId, [entry]);
  }
}
