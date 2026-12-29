import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { z } from "zod";
import type { SessionUser } from "../auth/auth.service.js";
import { bearer, User } from "../auth/auth.guard.js";
import { Zod } from "../http.js";
import { AssistantService } from "./assistant.service.js";

const proposeBody = z.strictObject({ coin: z.string().min(1) });
const adjustBody = z.strictObject({
  rr: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, "must be a decimal string").optional(),
  leverage: z.int().min(1).max(100).optional(),
});

@Controller("assistant/proposals")
export class AssistantController {
  constructor(@Inject(AssistantService) private readonly assistant: AssistantService) {}

  @Get()
  list(@User() u: SessionUser) {
    return this.assistant.list(u.id);
  }

  /** Each proposal can cost a model call, so this is limited per session, not per IP: a campus shares one address. */
  @Throttle({ default: { limit: 10, ttl: 60_000, getTracker: (req) => bearer(req as Request) ?? String(req.ip) } })
  @Post()
  propose(@User() u: SessionUser, @Body(new Zod(proposeBody)) b: z.infer<typeof proposeBody>) {
    return this.assistant.propose(u.id, b.coin);
  }

  @Patch(":id")
  adjust(@User() u: SessionUser, @Param("id", ParseUUIDPipe) id: string, @Body(new Zod(adjustBody)) b: z.infer<typeof adjustBody>) {
    return this.assistant.adjust(u.id, id, b);
  }

  @Post(":id/approve") @HttpCode(200)
  approve(@User() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.assistant.approve(u.id, id);
  }

  @Post(":id/cancel") @HttpCode(200)
  cancel(@User() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.assistant.cancel(u.id, id);
  }
}
