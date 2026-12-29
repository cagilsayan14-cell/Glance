import { Body, Controller, Get, HttpCode, Inject, Post, Req } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { z } from "zod";
import { Zod } from "../http.js";
import { AuthService, type SessionUser } from "./auth.service.js";
import { bearer, Public, User } from "./auth.guard.js";

const verifyBody = z.object({ message: z.string().max(4000), signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(2000) });

@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Public() @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post("nonce") @HttpCode(200)
  nonce() {
    return this.auth.nonce();
  }

  @Public() @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post("verify") @HttpCode(200)
  verify(@Body(new Zod(verifyBody)) b: z.infer<typeof verifyBody>) {
    return this.auth.verify(b.message, b.signature);
  }

  @Get("me")
  me(@User() user: SessionUser) {
    return { address: user.address };
  }

  @Post("logout") @HttpCode(204)
  logout(@Req() req: Request) {
    return this.auth.logout(bearer(req)!);
  }
}
