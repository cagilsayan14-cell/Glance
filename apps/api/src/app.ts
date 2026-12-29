import "reflect-metadata";
import type { Server } from "node:http";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import helmet from "helmet";
import { AppModule, type Externals } from "./app.module.js";
import type { Config } from "./config.js";
import { Db } from "./db.js";
import { JobsService } from "./jobs.service.js";
import { MarketService } from "./market/market.service.js";
import { RealtimeService } from "./realtime/realtime.service.js";

/** Build the app, migrate the database and start the loops. Used by main.ts and by the tests. */
export async function createApp(config: Config, migrationsDir: string, externals?: Externals): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.with(config, externals), { logger: config.NODE_ENV === "test" ? ["error"] : ["log", "warn", "error"] });
  app.set("trust proxy", 1); // one proxy (Railway, Fly, Caddy) in front, so rate limits see the client's IP
  app.use(helmet());
  app.enableCors({ origin: config.WEB_ORIGINS });
  app.enableShutdownHooks();
  await app.get(Db).migrate(migrationsDir);
  app.get(MarketService).start();
  app.get(RealtimeService).attach(app.getHttpServer() as Server);
  await app.listen(config.PORT);
  await app.get(JobsService).start();
  return app;
}
