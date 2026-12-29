import { Controller, Get, Inject, Res } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import type { Response } from "express";
import { Public } from "./auth/auth.guard.js";
import { Db } from "./db.js";
import { JobsService } from "./jobs.service.js";
import { MarketService } from "./market/market.service.js";

@Public()
@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(MarketService) private readonly market: MarketService, @Inject(JobsService) private readonly jobs: JobsService) {}

  /** 503 only when the database is down. An exchange outage is reported but must not make the host restart the API. */
  @Get()
  async health(@Res({ passthrough: true }) res: Response) {
    const database = await this.db.query("SELECT 1").then(() => true, () => false), exchange = this.market.status();
    if (!database) res.status(503);
    return { status: !database ? "down" : exchange.ok ? "ok" : "degraded", database, exchange, runsTradingLoops: this.jobs.active, uptimeSec: Math.floor(process.uptime()) };
  }
}
