import { Inject, Injectable, Logger } from "@nestjs/common";
import { COOLDOWN_SCANS, HIGHER_INTERVAL, HORIZON_INTERVAL, PROFILE_PACE, scoreSetup, type SetupScore } from "@glance/core";
import type { AlgoProfile, AlgoScore, AlgoState, LocalizedText, PlanSettings } from "@glance/shared";
import { Db } from "../db.js";
import { Events } from "../events.js";
import { fail } from "../http.js";
import { MarketService } from "../market/market.service.js";
import { LedgerService } from "../trading/ledger.service.js";
import { PlanService } from "../trading/plan.service.js";
import { TradingService } from "../trading/trading.service.js";

interface Run { user_id: string; run_id: string; status: AlgoState["status"]; profile: AlgoProfile; settings: PlanSettings; started_at: Date; halt_reason: string | null }

/** What a running algo keeps in memory. Losing it in a restart only means the next scan starts fresh. */
interface Runtime {
  runId: string;
  nextScanAt: number;
  lastScanAt: number | null;
  verifiedAt: number;
  scores: AlgoScore[];
  /** Setups the risk gate already rejected, as coin → candle, so each is logged once per candle. */
  rejected: Map<string, number>;
}

const VERIFY_EVERY_MS = 5 * 60_000;
const HALT: Record<"exchange_errors" | "chain_broken", LocalizedText> = {
  exchange_errors: { tr: "Borsa API'si art arda 3 kez hata verdi", en: "3 consecutive exchange API errors" },
  chain_broken: { tr: "Karar kaydı doğrulanamadı", en: "The decision log failed verification" },
};

type Setup = Extract<SetupScore, { why: null }>;

/** Algo mode: scan the plan's markets, score them with fixed rules and open at most one position per scan. */
@Injectable()
export class AlgoService {
  private readonly log = new Logger(AlgoService.name);
  private readonly runtimes = new Map<string, Runtime>();
  private readonly busy = new Set<string>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MarketService) private readonly market: MarketService,
    @Inject(PlanService) private readonly plans: PlanService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(TradingService) private readonly trading: TradingService,
    @Inject(Events) private readonly events: Events,
  ) {}

  async state(userId: string): Promise<AlgoState> {
    const { rows: [r] } = await this.db.query<Run>("SELECT * FROM algo_runs WHERE user_id = $1", [userId]);
    if (!r) return { status: "stopped", profile: null, settings: null, interval: null, startedAt: null, lastScanAt: null, haltReason: null, scores: [] };
    const rt = r.status === "running" ? this.runtimes.get(userId) : undefined;
    return {
      status: r.status, profile: r.profile, settings: r.settings, interval: HORIZON_INTERVAL[r.settings.horizon], startedAt: r.started_at.getTime(),
      lastScanAt: rt?.lastScanAt ?? null, haltReason: r.halt_reason, scores: rt?.scores ?? [],
    };
  }

  async start(userId: string, profile: AlgoProfile): Promise<AlgoState> {
    if (this.market.failing || this.market.list().length === 0) throw fail(503, "market_data_unavailable", "The exchange is not reachable right now");
    const saved = await this.plans.get(userId, profile);
    // The market list is fixed at start, so the log shows exactly what this run may trade.
    const settings = { ...saved, pairs: saved.pairs.length ? saved.pairs : this.market.topByVolume(PROFILE_PACE[profile].topByVolume) };
    const entry = await this.db.tx(async (q) => {
      await this.trading.lock(q, userId);
      if (!(await this.ledger.verifyIn(q, userId)).ok) throw fail(409, "chain_broken", "The decision log failed verification, trading is halted");
      const r = await q.query(
        `INSERT INTO algo_runs (user_id, status, profile, settings) VALUES ($1, 'running', $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET status = 'running', run_id = gen_random_uuid(), profile = EXCLUDED.profile, settings = EXCLUDED.settings, started_at = now(), halt_reason = NULL
         WHERE algo_runs.status <> 'running'`, [userId, profile, JSON.stringify(settings)]);
      if (r.rowCount !== 1) throw fail(409, "already_running", "Stop the running algo first");
      return this.ledger.append(q, userId, {
        mode: "algo", kind: "algo_start", title: { tr: "Algo başlatıldı", en: "Algo started" },
        data: { profile, pairs: settings.pairs.join(", "), horizon: settings.horizon, minScore: settings.minScore, minRr: settings.minRr, riskPct: settings.riskPct,
          maxOpenRiskPct: settings.maxOpenRiskPct, maxPositions: settings.maxPositions, maxLeverage: settings.maxLeverage, stopAtr: settings.stopAtr },
      });
    });
    this.trading.publish(userId, [entry]);
    this.events.emit("algo", userId);
    return this.state(userId);
  }

  /** Stop opening trades. Open positions keep their stops and targets. */
  async stop(userId: string): Promise<AlgoState> {
    if (!(await this.end(userId, "stopped", null))) throw fail(409, "not_running", "The algo is not running");
    return this.state(userId);
  }

  /** Called every second by the job runner: scan every algo that is due, each user independently. */
  async tick(now = Date.now()): Promise<void> {
    const { rows } = await this.db.query<Run>("SELECT * FROM algo_runs WHERE status = 'running'");
    for (const run of rows) {
      const id = run.user_id;
      let rt = this.runtimes.get(id);
      if (!rt || rt.runId !== run.run_id) {
        rt = { runId: run.run_id, nextScanAt: 0, lastScanAt: null, verifiedAt: 0, scores: [], rejected: new Map() };
        this.runtimes.set(id, rt);
      }
      if (this.busy.has(id) || now < rt.nextScanAt) continue;
      rt.nextScanAt = now + PROFILE_PACE[run.profile].scanSec * 1000;
      this.busy.add(id);
      void this.scan(run, rt)
        .catch((err: Error) => this.log.error(`Scan failed for ${id}: ${err.message}`))
        .finally(() => this.busy.delete(id));
    }
  }

  async scan(run: Run, rt: Runtime): Promise<void> {
    const { user_id: userId, settings } = run;
    if (this.market.failing) return void (await this.end(userId, "halted", "exchange_errors"));
    if (Date.now() - rt.verifiedAt > VERIFY_EVERY_MS) {
      if (!(await this.ledger.verify(userId)).ok) return void (await this.end(userId, "halted", "chain_broken"));
      rt.verifiedAt = Date.now();
    }
    const { rows } = await this.db.query<{ coin: string; open: boolean }>(
      "SELECT coin, status = 'open' AS open FROM positions WHERE user_id = $1 AND (status = 'open' OR closed_at > now() - make_interval(secs => $2))",
      [userId, COOLDOWN_SCANS * PROFILE_PACE[run.profile].scanSec]);
    const open = new Set(rows.filter((r) => r.open).map((r) => r.coin)), cooling = new Set(rows.map((r) => r.coin));
    if (open.size < settings.maxPositions) {
      const setups = await this.scoreAll(settings, open, rt);
      for (const { coin, setup } of setups) {
        if (cooling.has(coin) || rt.rejected.get(coin) === setup.barTime) continue;
        if (await this.tryOpen(run, rt, coin, setup)) break;
      }
    }
    rt.lastScanAt = Date.now();
    this.events.emit("algo", userId);
  }

  /** Score every free market; returns those above the threshold, best first. */
  private async scoreAll(s: PlanSettings, open: Set<string>, rt: Runtime): Promise<{ coin: string; setup: Setup }[]> {
    const interval = HORIZON_INTERVAL[s.horizon], higher = HIGHER_INTERVAL[interval]!, scores: AlgoScore[] = [], setups: { coin: string; setup: Setup }[] = [];
    for (const coin of s.pairs) {
      if (open.has(coin)) continue;
      if (rt.lastScanAt === null) rt.scores = [...scores]; // show progress: the first scan loads every candle series
      const series = await Promise.all([this.market.getCandles(coin, interval), this.market.getCandles(coin, higher)]).catch(() => null);
      const m = this.market.live(coin); // read after the candles, which may have waited for the rate limit
      if (!series || !m) continue;
      const r = scoreSetup({ candles: series[0].slice(-200), higher: series[1].slice(-200), mark: m.snapshot.markPx, fundingHourly: m.snapshot.fundingHourly, stopAtr: s.stopAtr });
      if (!r) continue;
      scores.push({ coin, side: r.side, points: r.points, why: r.why });
      if (r.why === null && r.points >= s.minScore) setups.push({ coin, setup: r });
    }
    rt.scores = scores.sort((a, b) => b.points - a.points);
    return setups.sort((a, b) => b.setup.points - a.setup.points);
  }

  private async tryOpen(run: Run, rt: Runtime, coin: string, setup: Setup): Promise<boolean> {
    const { user_id: userId, settings } = run;
    const { order } = await this.trading.draft(userId, { coin, side: setup.side, stop: setup.stop, settings });
    const higher = HIGHER_INTERVAL[HORIZON_INTERVAL[settings.horizon]]!;
    const r = await this.trading.open({
      userId, mode: "algo", order, settings, score: setup.points,
      reasons: [{
        tr: `Fırsat puanı ${setup.points}/100 (eşik ${settings.minScore}). ${higher} trendi aynı yönde, giriş EMA20'ye geri çekilmede. Stop son 10 mumun ${setup.side === "long" ? "dibinin altında" : "tepesinin üstünde"}.`,
        en: `Setup score ${setup.points}/100 (threshold ${settings.minScore}). The ${higher} trend agrees and the entry is a pullback to EMA20. The stop is beyond the 10-candle swing.`,
      }],
      // The user may have pressed Stop while this scan was running.
    }, async (q) => (await q.query("SELECT 1 FROM algo_runs WHERE user_id = $1 AND status = 'running' AND run_id = $2", [userId, run.run_id])).rowCount === 1);
    if (r.status === "rejected") rt.rejected.set(coin, setup.barTime);
    if (r.status === "chain_broken") await this.end(userId, "halted", "chain_broken");
    return r.status === "filled" || r.status === "chain_broken" || r.status === "already_handled";
  }

  private async end(userId: string, status: "stopped" | "halted", reason: keyof typeof HALT | null): Promise<boolean> {
    const entry = await this.db.tx(async (q) => {
      await this.trading.lock(q, userId);
      const r = await q.query("UPDATE algo_runs SET status = $2, halt_reason = $3 WHERE user_id = $1 AND status = 'running'", [userId, status, reason]);
      if (r.rowCount !== 1) return null;
      return this.ledger.append(q, userId, {
        mode: "algo", kind: reason ? "algo_halt" : "algo_stop", reasons: reason ? [HALT[reason]] : [], data: { reason },
        title: reason ? { tr: "Algo güvenlik nedeniyle durdu", en: "Algo halted by the circuit breaker" } : { tr: "Algo durduruldu", en: "Algo stopped" },
      });
    });
    if (!entry) return false;
    this.runtimes.delete(userId);
    this.trading.publish(userId, [entry]);
    this.events.emit("algo", userId);
    return true;
  }
}
