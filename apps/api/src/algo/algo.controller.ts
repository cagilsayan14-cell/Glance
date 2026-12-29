import { Body, Controller, Get, HttpCode, Inject, Post } from "@nestjs/common";
import { z } from "zod";
import type { SessionUser } from "../auth/auth.service.js";
import { User } from "../auth/auth.guard.js";
import { Zod } from "../http.js";
import { AlgoService } from "./algo.service.js";

const startBody = z.strictObject({ profile: z.enum(["high", "medium", "low", "manual"]) });

@Controller("algo")
export class AlgoController {
  constructor(@Inject(AlgoService) private readonly algo: AlgoService) {}

  @Get()
  state(@User() u: SessionUser) {
    return this.algo.state(u.id);
  }

  /** Runs with the settings saved in the plan of the same name. */
  @Post("start") @HttpCode(200)
  start(@User() u: SessionUser, @Body(new Zod(startBody)) b: z.infer<typeof startBody>) {
    return this.algo.start(u.id, b.profile);
  }

  @Post("stop") @HttpCode(200)
  stop(@User() u: SessionUser) {
    return this.algo.stop(u.id);
  }
}
