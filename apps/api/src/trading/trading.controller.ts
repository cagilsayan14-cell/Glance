import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query } from "@nestjs/common";
import type { PlanScope, PlanSettings } from "@glance/shared";
import { z } from "zod";
import type { SessionUser } from "../auth/auth.service.js";
import { User } from "../auth/auth.guard.js";
import { Zod } from "../http.js";
import { LedgerService } from "./ledger.service.js";
import { planScope, planSettings, PlanService } from "./plan.service.js";
import { TradingService } from "./trading.service.js";

const positionQuery = z.object({ status: z.enum(["open", "closed"]).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) });
const ledgerQuery = z.object({ before: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const resetBody = z.object({ balance: z.string().regex(/^[1-9]\d{0,8}(\.\d{1,2})?$/, "must be between 1 and 999999999") });

@Controller()
export class TradingController {
  constructor(
    @Inject(TradingService) private readonly trading: TradingService,
    @Inject(PlanService) private readonly plans: PlanService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  @Get("account")
  account(@User() u: SessionUser) {
    return this.trading.account(u.id);
  }

  @Post("account/reset") @HttpCode(200)
  reset(@User() u: SessionUser, @Body(new Zod(resetBody)) b: z.infer<typeof resetBody>) {
    return this.trading.resetAccount(u.id, b.balance);
  }

  @Get("plans")
  listPlans(@User() u: SessionUser) {
    return this.plans.list(u.id);
  }

  @Put("plans/:scope")
  savePlan(@User() u: SessionUser, @Param("scope", new Zod(planScope)) scope: PlanScope, @Body(new Zod(planSettings)) s: PlanSettings) {
    return this.plans.save(u.id, scope, s);
  }

  @Get("positions")
  positions(@User() u: SessionUser, @Query(new Zod(positionQuery)) q: z.infer<typeof positionQuery>) {
    return this.trading.positions(u.id, q.status, q.limit);
  }

  @Post("positions/:id/close") @HttpCode(200)
  close(@User() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.trading.closeManually(u.id, id);
  }

  @Get("ledger")
  entries(@User() u: SessionUser, @Query(new Zod(ledgerQuery)) q: z.infer<typeof ledgerQuery>) {
    return this.ledger.list(u.id, q.limit, q.before);
  }

  @Get("ledger/verify")
  verify(@User() u: SessionUser) {
    return this.ledger.verify(u.id);
  }
}
