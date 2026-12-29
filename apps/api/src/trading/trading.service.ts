import { Inject, Injectable } from "@nestjs/common";
import {
  amount, buildOrder, currentLiquidationPrice, D, fillEntry, fillExit, gatePassed, riskGate, unrealizedPnl,
  type GateLimits, type Num, type OpenPosition,
} from "@glance/core";
import type { Account, CloseReason, GateCheck, LedgerEntry, LocalizedText, Mode, OrderDraft, PlanSettings, Position, Side } from "@glance/shared";
import { Db, type Queryable } from "../db.js";
import { Events } from "../events.js";
import { fail } from "../http.js";
import { MarketService } from "../market/market.service.js";
import { LedgerService } from "./ledger.service.js";

export interface PositionRow {
  id: string; user_id: string; mode: Mode; venue: "paper"; coin: string; side: Side; size: string; leverage: number; max_leverage: number;
  entry_price: string; stop: string; target: string; margin: string; risk: string; fees: string; funding: string; score: number | null;
  status: "open" | "closed"; opened_at: Date; funded_until: Date;
  exit_price: string | null; close_reason: CloseReason | null; realized_pnl: string | null; closed_at: Date | null;
}

export type OpenResult =
  | { status: "filled"; positionId: string; checks: GateCheck[] }
  | { status: "rejected"; checks: GateCheck[] }
  | { status: "price_moved" | "position_exists" | "chain_broken" };

export interface OpenRequest {
  userId: string;
  mode: Mode;
  order: OrderDraft;
  settings: PlanSettings;
  reasons: LocalizedText[];
  score?: number;
  proposalId?: string;
}

export const toOpen = (r: PositionRow): OpenPosition => ({
  side: r.side, size: r.size, entryPrice: r.entry_price, stop: r.stop, target: r.target, margin: r.margin, funding: r.funding, maxLeverage: r.max_leverage,
});

const CLOSE_TITLE: Record<CloseReason, LocalizedText> = {
  stop: { tr: "stop ile kapandı", en: "closed at the stop" },
  target: { tr: "hedefte kapandı", en: "closed at the target" },
  manual: { tr: "elle kapatıldı", en: "closed by the user" },
  liquidation: { tr: "likide oldu", en: "was liquidated" },
};

/**
 * Every change to a user's balance, positions and decision log goes through here. Each one is a single
 * transaction that first locks the account row, so Assistant and Algo can never both use the same free risk.
 */
@Injectable()
export class TradingService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MarketService) private readonly market: MarketService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(Events) private readonly events: Events,
  ) {}

  /** Size an order from the user's plan and check it. Reads only; `open` checks again before anything happens. */
  async draft(userId: string, i: { coin: string; side: Side; stop: Num; target?: Num; rr?: Num; leverage?: number; settings: PlanSettings }) {
    const { instrument, snapshot } = await this.market.quote(i.coin);
    const a = await this.accountIn(this.db, userId), limits = this.limits(a, i.settings), costs = this.market.costs(i.coin);
    const order = buildOrder({
      instrument, side: i.side, mark: snapshot.markPx, stop: i.stop, costs, riskAmount: limits.riskAmount,
      leverage: i.leverage ?? Math.min(i.settings.maxLeverage, instrument.maxLeverage),
      ...(i.target !== undefined ? { target: i.target } : { rr: i.rr ?? i.settings.minRr }),
    });
    return { order, checks: riskGate(order, instrument, limits, this.context(a), costs) };
  }

  /**
   * Send an order: verify the log, run the gate on current numbers, fill, save and log.
   * `claim` runs first in the same transaction and returns false if someone else already handled the request.
   */
  async open(r: OpenRequest, claim?: (q: Queryable) => Promise<boolean>): Promise<OpenResult | { status: "already_handled" }> {
    const { instrument, snapshot } = await this.market.quote(r.order.coin);
    const { coin, side } = r.order, costs = this.market.costs(coin), log: LedgerEntry[] = [];
    const base = { mode: r.mode, coin, side };
    const result = await this.db.tx(async (q): Promise<OpenResult | { status: "already_handled" }> => {
      const a = await this.lock(q, r.userId);
      if (claim && !(await claim(q))) return { status: "already_handled" };
      if (!(await this.ledger.verifyIn(q, r.userId)).ok) return { status: "chain_broken" };
      /** The user approved, so the log must say why nothing was sent. The algo just tries again later. */
      const notSent = async <S extends "price_moved" | "position_exists">(status: S, reason: LocalizedText) => {
        if (r.mode === "assistant") {
          log.push(await this.ledger.append(q, r.userId, {
            ...base, kind: "rejection", reasons: [reason], data: { ...orderData(r.order), markPrice: snapshot.markPx, proposalId: r.proposalId ?? null, reason: status },
            title: { tr: `${coin} ${side} onaylandı ama gönderilmedi`, en: `${coin} ${side} approved but not sent` },
          }));
        }
        return { status };
      };
      if (a.coins.includes(coin)) return notSent("position_exists", { tr: "Bu piyasada zaten açık pozisyon var", en: "There is already an open position in this market" });

      const checks = riskGate(r.order, instrument, this.limits(a, r.settings), this.context(a), costs);
      if (!gatePassed(checks)) {
        log.push(await this.ledger.append(q, r.userId, {
          ...base, kind: "rejection", checks, reasons: r.reasons, data: orderData(r.order),
          title: { tr: `${coin} ${side} reddedildi`, en: `${coin} ${side} rejected` },
        }));
        if (r.proposalId) await q.query("UPDATE proposals SET status = 'blocked', checks = $2 WHERE id = $1", [r.proposalId, JSON.stringify(checks)]);
        return { status: "rejected", checks };
      }
      const fill = fillEntry(r.order, snapshot.markPx, instrument.maxLeverage, costs);
      if (!fill) return notSent("price_moved", { tr: "Fiyat onaylanan girişi geçti", en: "The price moved past the approved entry" });

      if (r.mode === "assistant") {
        log.push(await this.ledger.append(q, r.userId, {
          ...base, kind: "approval", checks, reasons: r.reasons, data: { ...orderData(r.order), proposalId: r.proposalId ?? null },
          title: { tr: `${coin} ${side} kullanıcı tarafından onaylandı`, en: `${coin} ${side} approved by the user` },
        }));
      }
      const { rows: [p] } = await q.query<{ id: string }>(
        `INSERT INTO positions (user_id, proposal_id, mode, venue, coin, side, size, leverage, max_leverage, entry_price, stop, target, margin, risk, fees, score)
         VALUES ($1, $2, $3, 'paper', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [r.userId, r.proposalId ?? null, r.mode, coin, side, r.order.size, r.order.leverage, instrument.maxLeverage, fill.price,
          r.order.stop, r.order.target, fill.margin, fill.risk, fill.fee, r.score ?? null]);
      if (r.proposalId) await q.query("UPDATE proposals SET status = 'approved' WHERE id = $1", [r.proposalId]);
      await this.credit(q, r.userId, new D(fill.fee).negated());
      log.push(await this.ledger.append(q, r.userId, {
        ...base, kind: "fill", checks, reasons: r.reasons,
        title: { tr: `${coin} ${side} açıldı (sanal hesap)`, en: `${coin} ${side} opened (paper account)` },
        data: { ...orderData(r.order), positionId: p!.id, fillPrice: fill.price, fee: fill.fee, risk: fill.risk, score: r.score ?? null },
      }));
      return { status: "filled", positionId: p!.id, checks };
    });
    this.publish(r.userId, log);
    return result;
  }

  /** Close at the given mark. false if the position was already closed. */
  async close(position: Pick<PositionRow, "id" | "user_id">, reason: CloseReason, mark: string): Promise<boolean> {
    const entry = await this.db.tx(async (q) => {
      await this.lock(q, position.user_id);
      const { rows: [p] } = await q.query<PositionRow>("SELECT * FROM positions WHERE id = $1 AND user_id = $2 AND status = 'open'", [position.id, position.user_id]);
      if (!p) return null;
      // shortcut: a close in the seconds between a full hour and the funding job skips that hour's payment.
      const exit = fillExit(toOpen(p), reason, mark, this.market.costs(p.coin));
      const fees = new D(p.fees).plus(exit.fee), pnl = new D(exit.grossPnl).minus(fees).plus(p.funding);
      await q.query("UPDATE positions SET status = 'closed', exit_price = $2, close_reason = $3, realized_pnl = $4, fees = $5, closed_at = now() WHERE id = $1",
        [p.id, exit.price, reason, amount(pnl), amount(fees)]);
      // The entry fee and funding were booked when they happened.
      await this.credit(q, p.user_id, new D(exit.grossPnl).minus(exit.fee));
      return this.ledger.append(q, p.user_id, {
        mode: p.mode, kind: "close", coin: p.coin, side: p.side,
        title: { tr: `${p.coin} ${p.side} ${CLOSE_TITLE[reason].tr}`, en: `${p.coin} ${p.side} ${CLOSE_TITLE[reason].en}` },
        data: { positionId: p.id, reason, markPrice: mark, exitPrice: exit.price, fees: amount(fees), funding: p.funding, realizedPnl: amount(pnl), r: new D(pnl).div(p.risk).toFixed(2) },
      });
    });
    if (entry) this.publish(position.user_id, [entry]);
    return entry !== null;
  }

  async closeManually(userId: string, id: string): Promise<Position> {
    const { rows: [p] } = await this.db.query<PositionRow>("SELECT * FROM positions WHERE id = $1 AND user_id = $2", [id, userId]);
    if (!p) throw fail(404, "not_found", "Position not found");
    const { snapshot } = await this.market.quote(p.coin);
    if (!(await this.close(p, "manual", snapshot.markPx))) throw fail(409, "already_closed", "The position is already closed");
    return this.position(id);
  }

  async position(id: string): Promise<Position> {
    return this.view((await this.db.query<PositionRow>("SELECT * FROM positions WHERE id = $1", [id])).rows[0]!);
  }

  async positions(userId: string, status?: "open" | "closed", limit = 100): Promise<Position[]> {
    const { rows } = await this.db.query<PositionRow>(
      "SELECT * FROM positions WHERE user_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY COALESCE(closed_at, opened_at) DESC LIMIT $3", [userId, status ?? null, limit]);
    return rows.map((r) => this.view(r));
  }

  async account(userId: string): Promise<Account> {
    const a = await this.accountIn(this.db, userId);
    return { balance: a.balance, marginUsed: a.marginUsed, available: this.context(a).availableBalance as string, openRisk: a.openRisk, openPositions: a.coins.length };
  }

  /** Start the paper account again with another balance. History and the decision log stay. */
  async resetAccount(userId: string, balance: string): Promise<Account> {
    const entry = await this.db.tx(async (q) => {
      const a = await this.lock(q, userId);
      if (a.coins.length > 0) throw fail(409, "positions_open", "Close the open positions first");
      await q.query("UPDATE accounts SET balance = $2 WHERE user_id = $1", [userId, balance]);
      return this.ledger.append(q, userId, {
        mode: "assistant", kind: "account_reset", title: { tr: "Sanal hesap bakiyesi değiştirildi", en: "Paper account balance changed" }, data: { from: a.balance, to: balance },
      });
    });
    this.publish(userId, [entry]);
    return this.account(userId);
  }

  publish(userId: string, entries: LedgerEntry[]) {
    for (const e of entries) this.events.emit("ledger", userId, e);
    if (entries.length) this.events.emit("account", userId);
  }

  async credit(q: Queryable, userId: string, delta: Num) {
    await q.query("UPDATE accounts SET balance = balance + $2 WHERE user_id = $1", [userId, amount(delta)]);
  }

  /** Lock the account for the rest of the transaction and read its state. */
  async lock(q: Queryable, userId: string) {
    await q.query("SELECT 1 FROM accounts WHERE user_id = $1 FOR UPDATE", [userId]);
    return this.accountIn(q, userId);
  }

  private async accountIn(q: Queryable, userId: string) {
    const { rows: [r] } = await q.query<{ balance: string; margin: string; risk: string; coins: string[] }>(
      `SELECT a.balance, COALESCE(sum(p.margin), 0) AS margin, COALESCE(sum(p.risk), 0) AS risk,
              COALESCE(array_agg(p.coin) FILTER (WHERE p.id IS NOT NULL), '{}') AS coins
       FROM accounts a LEFT JOIN positions p ON p.user_id = a.user_id AND p.status = 'open'
       WHERE a.user_id = $1 GROUP BY a.user_id`, [userId]);
    return { balance: r!.balance, marginUsed: r!.margin, openRisk: r!.risk, coins: r!.coins };
  }

  private context(a: { balance: string; marginUsed: string; openRisk: string; coins: string[] }) {
    return { openRisk: a.openRisk, openPositions: a.coins.length, availableBalance: new D(a.balance).minus(a.marginUsed).toString() };
  }

  private limits(a: { balance: string }, s: PlanSettings): GateLimits {
    const pct = (v: string) => D.max(0, new D(a.balance).times(v).div(100));
    return { minRr: s.minRr, riskAmount: pct(s.riskPct), maxOpenRisk: pct(s.maxOpenRiskPct), maxPositions: s.maxPositions, maxLeverage: s.maxLeverage };
  }

  private view(r: PositionRow): Position {
    const open = toOpen(r), mark = r.status === "open" ? this.market.live(r.coin)?.snapshot.markPx ?? null : null;
    return {
      id: r.id, mode: r.mode, venue: r.venue, coin: r.coin, side: r.side, size: r.size, leverage: r.leverage, entryPrice: r.entry_price,
      stop: r.stop, target: r.target, margin: r.margin, liquidationPrice: amount(currentLiquidationPrice(open)), risk: r.risk, funding: r.funding, fees: r.fees,
      score: r.score, status: r.status, openedAt: r.opened_at.getTime(),
      markPrice: mark, unrealizedPnl: mark === null ? null : amount(unrealizedPnl(open, mark)),
      exitPrice: r.exit_price, closeReason: r.close_reason, realizedPnl: r.realized_pnl, closedAt: r.closed_at?.getTime() ?? null,
    };
  }
}

export const orderData = (o: OrderDraft) => ({
  entry: o.entry, expectedFill: o.expectedFill, stop: o.stop, target: o.target, size: o.size, leverage: o.leverage, risk: o.risk, rr: o.rr,
});
