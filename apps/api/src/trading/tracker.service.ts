import { Inject, Injectable, Logger } from "@nestjs/common";
import { amount, fundingPayment, trigger } from "@glance/core";
import { Db } from "../db.js";
import { MarketService } from "../market/market.service.js";
import { LedgerService } from "./ledger.service.js";
import { toOpen, TradingService, type PositionRow } from "./trading.service.js";

/** Watches open positions: stops, targets, liquidations and hourly funding. Runs even while the algo is halted. */
@Injectable()
export class TrackerService {
  private readonly log = new Logger(TrackerService.name);

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MarketService) private readonly market: MarketService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(TradingService) private readonly trading: TradingService,
  ) {}

  /** Close every position whose stop, target or liquidation price was reached. Stale prices never trigger anything. */
  async checkExits(): Promise<void> {
    const { rows } = await this.db.query<PositionRow>("SELECT * FROM positions WHERE status = 'open'");
    this.market.setHotDexes(rows.map((r) => (r.coin.includes(":") ? r.coin.split(":")[0]! : "")));
    for (const r of rows) {
      const mark = this.market.live(r.coin)?.snapshot.markPx;
      const reason = mark && trigger(toOpen(r), mark);
      if (!mark || !reason) continue;
      await this.trading.close(r, reason, mark).catch((err: Error) => this.log.error(`Closing position ${r.id} failed: ${err.message}`));
    }
  }

  /** Apply every funding hour that has passed since the last one. Also catches up after downtime. */
  async applyFunding(): Promise<void> {
    const { rows } = await this.db.query<PositionRow>(
      // A minute after the hour, so the exchange has published the rate.
      "SELECT * FROM positions WHERE status = 'open' AND funded_until < date_trunc('hour', now() - interval '1 minute')");
    const byCoin = Map.groupBy(rows, (r) => r.coin);
    for (const [coin, positions] of byCoin) {
      const oracle = this.market.live(coin)?.snapshot.oraclePx;
      if (!oracle) continue;
      try {
        const rates = await this.market.fundingSince(coin, Math.min(...positions.map((p) => p.funded_until.getTime())));
        for (const p of positions) for (const r of rates) if (r.hour > p.funded_until.getTime()) await this.payFunding(p, r.hour, r.rate, oracle);
      } catch (err) {
        this.log.warn(`Funding for ${coin} failed, will retry: ${(err as Error).message}`);
      }
    }
  }

  private async payFunding(p: PositionRow, hour: number, rate: string, oracle: string) {
    // The history has no oracle price, so late hours use the current one.
    const paid = amount(fundingPayment(p, oracle, rate));
    const entry = await this.db.tx(async (q) => {
      await this.trading.lock(q, p.user_id);
      const updated = await q.query("UPDATE positions SET funding = funding + $2, funded_until = $3 WHERE id = $1 AND status = 'open' AND funded_until < $3", [p.id, paid, new Date(hour)]);
      if (updated.rowCount !== 1) return null;
      await q.query("INSERT INTO funding_payments (position_id, hour, rate, amount) VALUES ($1, $2, $3, $4)", [p.id, new Date(hour), rate, paid]);
      await this.trading.credit(q, p.user_id, paid);
      return this.ledger.append(q, p.user_id, {
        mode: p.mode, kind: "funding", coin: p.coin, side: p.side,
        title: { tr: `${p.coin} funding ödemesi`, en: `${p.coin} funding payment` },
        data: { positionId: p.id, hour, rate, oraclePrice: oracle, amount: paid },
      });
    });
    if (entry) this.trading.publish(p.user_id, [entry]);
  }
}
