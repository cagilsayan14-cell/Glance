import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import { INTERVAL_MS } from "@glance/hyperliquid";
import type { CandleInterval } from "@glance/shared";
import { z } from "zod";
import { Public } from "../auth/auth.guard.js";
import { Zod } from "../http.js";
import { MarketService } from "./market.service.js";

const candleQuery = z.object({
  coin: z.string().min(1),
  interval: z.enum(Object.keys(INTERVAL_MS) as [CandleInterval, ...CandleInterval[]]).default("1h"),
  limit: z.coerce.number().int().min(1).max(300).default(200),
});

@Public()
@Controller()
export class MarketController {
  constructor(@Inject(MarketService) private readonly market: MarketService) {}

  @Get("markets")
  list() {
    return this.market.list();
  }

  @Get("markets/:coin")
  one(@Param("coin") coin: string) {
    return this.market.get(coin);
  }

  @Get("candles")
  async candles(@Query(new Zod(candleQuery)) q: z.infer<typeof candleQuery>) {
    return (await this.market.getCandles(q.coin, q.interval, 20_000)).slice(-q.limit);
  }
}
