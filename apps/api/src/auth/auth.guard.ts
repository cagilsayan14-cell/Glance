import { createParamDecorator, Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { fail } from "../http.js";
import { AuthService, type SessionUser } from "./auth.service.js";

const PUBLIC = "glance:public";
export const Public = () => SetMetadata(PUBLIC, true);

type AuthedRequest = Request & { user?: SessionUser };
export const bearer = (req: Request) => req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];

/** Every route needs a session unless it is marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService, @Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>(), token = bearer(req);
    const user = token ? await this.auth.session(token) : null;
    if (!user) throw fail(401, "unauthorized", "Sign in first");
    req.user = user;
    return true;
  }
}

export const User = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().user!);
