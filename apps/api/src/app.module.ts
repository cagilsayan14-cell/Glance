import Anthropic from "@anthropic-ai/sdk";
import { Module, type DynamicModule } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { HyperliquidInfoClient } from "@glance/hyperliquid";
import { AlgoController } from "./algo/algo.controller.js";
import { AlgoService } from "./algo/algo.service.js";
import { AssistantController } from "./assistant/assistant.controller.js";
import { AssistantService } from "./assistant/assistant.service.js";
import { ClaudeProvider, PROPOSAL_PROVIDER, RuleProvider, type ProposalProvider } from "./assistant/provider.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthService } from "./auth/auth.service.js";
import { CONFIG, type Config } from "./config.js";
import { Db } from "./db.js";
import { Events } from "./events.js";
import { HealthController } from "./health.controller.js";
import { JobsService } from "./jobs.service.js";
import { MarketController } from "./market/market.controller.js";
import { HL_CLIENT, MarketService } from "./market/market.service.js";
import { RealtimeService } from "./realtime/realtime.service.js";
import { LedgerService } from "./trading/ledger.service.js";
import { PlanService } from "./trading/plan.service.js";
import { TrackerService } from "./trading/tracker.service.js";
import { TradingController } from "./trading/trading.controller.js";
import { TradingService } from "./trading/trading.service.js";

/** Replaced by fakes in tests. */
export interface Externals {
  hyperliquid?: HyperliquidInfoClient;
  proposals?: ProposalProvider;
}

const proposalProvider = (c: Config): ProposalProvider =>
  c.ANTHROPIC_API_KEY ? new ClaudeProvider(new Anthropic({ apiKey: c.ANTHROPIC_API_KEY }), c.ANTHROPIC_MODEL) : new RuleProvider();

// Constructor parameters use explicit @Inject(...): the build (esbuild) does not emit decorator type metadata.
@Module({})
export class AppModule {
  static with(config: Config, x: Externals = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [ThrottlerModule.forRoot([{ limit: 300, ttl: 60_000 }])],
      controllers: [HealthController, MarketController, AuthController, TradingController, AssistantController, AlgoController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: HL_CLIENT, useValue: x.hyperliquid ?? new HyperliquidInfoClient({ network: config.HL_DATA_NETWORK }) },
        { provide: PROPOSAL_PROVIDER, useValue: x.proposals ?? proposalProvider(config) },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        Db, Events, MarketService, AuthService, LedgerService, PlanService, TradingService, TrackerService, AssistantService, AlgoService, RealtimeService, JobsService,
      ],
    };
  }
}
