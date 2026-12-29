import { Inject, Injectable } from "@nestjs/common";
import { D, DEFAULT_SETTINGS } from "@glance/core";
import type { Plan, PlanScope, PlanSettings } from "@glance/shared";
import { z } from "zod";
import { Db } from "../db.js";
import { fail } from "../http.js";
import { MarketService } from "../market/market.service.js";

/** These limits only keep the maths valid; they are not risk advice. */
const decimal = (min: string, max: string) =>
  z.string().regex(/^\d{1,9}(\.\d{1,4})?$/, { error: "must be a decimal string", abort: true })
    .refine((v) => new D(v).gte(min) && new D(v).lte(max), `must be between ${min} and ${max}`);

export const planScope = z.enum(["assistant", "high", "medium", "low", "manual"]);
export const planSettings = z.strictObject({
  pairs: z.array(z.string()).max(20).transform((p) => [...new Set(p)]),
  horizon: z.enum(["scalp", "swing", "position"]),
  minRr: decimal("0.1", "50"),
  riskPct: decimal("0.01", "100"),
  maxOpenRiskPct: decimal("0.01", "100"),
  maxPositions: z.int().min(1).max(100),
  maxLeverage: z.int().min(1).max(100),
  stopAtr: decimal("0.1", "20"),
  minScore: z.int().min(0).max(100),
});

@Injectable()
export class PlanService {
  constructor(@Inject(Db) private readonly db: Db, @Inject(MarketService) private readonly market: MarketService) {}

  async list(userId: string): Promise<Plan[]> {
    const { rows } = await this.db.query<{ scope: PlanScope; settings: PlanSettings; updated_at: Date }>(
      "SELECT scope, settings, updated_at FROM plans WHERE user_id = $1", [userId]);
    const saved = new Map(rows.map((r) => [r.scope, r]));
    return planScope.options.map((scope) => {
      const r = saved.get(scope);
      return { scope, settings: r?.settings ?? DEFAULT_SETTINGS[scope], updatedAt: r?.updated_at.getTime() ?? 0 };
    });
  }

  async get(userId: string, scope: PlanScope): Promise<PlanSettings> {
    const { rows } = await this.db.query<{ settings: PlanSettings }>("SELECT settings FROM plans WHERE user_id = $1 AND scope = $2", [userId, scope]);
    return rows[0]?.settings ?? DEFAULT_SETTINGS[scope];
  }

  async save(userId: string, scope: PlanScope, settings: PlanSettings): Promise<Plan> {
    for (const coin of settings.pairs) this.market.get(coin);
    if (scope === "manual" && settings.pairs.length === 0) throw fail(400, "invalid_input", "Pick at least one market");
    const { rows: [r] } = await this.db.query<{ updated_at: Date }>(
      `INSERT INTO plans (user_id, scope, settings) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, scope) DO UPDATE SET settings = EXCLUDED.settings, updated_at = now() RETURNING updated_at`,
      [userId, scope, JSON.stringify(settings)]);
    return { scope, settings, updatedAt: r!.updated_at.getTime() };
  }
}
