import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type BeforeApplicationShutdown } from "@nestjs/common";
import { AlgoService } from "./algo/algo.service.js";
import { Db } from "./db.js";
import { TrackerService } from "./trading/tracker.service.js";

const LEASE = "trading", LEASE_SEC = 15, RENEW_MS = 5_000;

/**
 * Runs the background loops: position tracking, funding and the algo scan. Two instances can overlap during a
 * deploy, so only the one holding the database lease works; the other takes over when the lease is released
 * or expires. A lease row (unlike a session lock) also works through a connection pooler.
 */
@Injectable()
export class JobsService implements BeforeApplicationShutdown {
  private readonly log = new Logger(JobsService.name);
  private readonly holder = randomUUID();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<string>();
  private leaseUntil = 0;
  private stopping = false;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TrackerService) private readonly tracker: TrackerService,
    @Inject(AlgoService) private readonly algo: AlgoService,
  ) {}

  async start(): Promise<void> {
    await this.once("lease", () => this.renew());
    this.every(RENEW_MS, "lease", () => this.renew(), false);
    this.every(1_000, "exits", () => this.tracker.checkExits());
    this.every(1_000, "algo", () => this.algo.tick());
    this.every(30_000, "funding", () => this.tracker.applyFunding());
  }

  get active(): boolean {
    return !this.stopping && Date.now() < this.leaseUntil;
  }

  async beforeApplicationShutdown() {
    this.stopping = true;
    this.timers.forEach(clearInterval);
    await this.db.query("DELETE FROM job_leases WHERE name = $1 AND holder = $2", [LEASE, this.holder]).catch(() => undefined);
  }

  private async renew() {
    const asked = Date.now();
    const r = await this.db.query(
      `INSERT INTO job_leases VALUES ($1, $2, now() + make_interval(secs => $3))
       ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
       WHERE job_leases.holder = EXCLUDED.holder OR job_leases.expires_at < now()`, [LEASE, this.holder, LEASE_SEC]);
    const was = this.active;
    // A few seconds shorter than the row, so this instance stops before another may start.
    this.leaseUntil = r.rowCount === 1 ? asked + (LEASE_SEC - 3) * 1000 : 0;
    if (was !== this.active) this.log.log(this.active ? "This instance now runs the trading loops" : "Another instance runs the trading loops");
  }

  private every(ms: number, name: string, fn: () => Promise<void>, needsLease = true) {
    this.timers.push(setInterval(() => { if (!needsLease || this.active) void this.once(name, fn); }, ms));
  }

  /** Never overlaps with itself, and an error never stops the loop. */
  private async once(name: string, fn: () => Promise<void>) {
    if (this.running.has(name) || this.stopping) return;
    this.running.add(name);
    try {
      await fn();
    } catch (err) {
      this.log.error(`Job ${name} failed: ${(err as Error).message}`);
    } finally {
      this.running.delete(name);
    }
  }
}
