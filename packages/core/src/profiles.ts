import type { AlgoProfile, PlanScope, PlanSettings } from "@glance/shared";

/** Starting values only; every field is user-editable. Same numbers as the demo, plus a 5x leverage default. */
const base = { pairs: [] as string[], stopAtr: "1.5", maxLeverage: 5 };

export const DEFAULT_SETTINGS: Record<PlanScope, PlanSettings> = {
  assistant: { ...base, pairs: ["BTC", "ETH", "SOL"], horizon: "swing", riskPct: "1", minRr: "2", maxPositions: 3, maxOpenRiskPct: "3", minScore: 0 },
  high: { ...base, horizon: "scalp", riskPct: "2", minRr: "1.5", maxPositions: 5, maxOpenRiskPct: "10", minScore: 70 },
  medium: { ...base, horizon: "swing", riskPct: "1", minRr: "2", maxPositions: 3, maxOpenRiskPct: "3", minScore: 75 },
  low: { ...base, pairs: ["BTC", "ETH"], horizon: "position", riskPct: "0.5", minRr: "2.5", maxPositions: 2, maxOpenRiskPct: "1", minScore: 80 },
  manual: { ...base, pairs: ["BTC", "SOL"], horizon: "swing", riskPct: "1", minRr: "2", maxPositions: 3, maxOpenRiskPct: "3", minScore: 75 },
};

/** Scan pace, and how many markets (by 24h volume) to scan when the plan names none. */
export const PROFILE_PACE: Record<AlgoProfile, { scanSec: number; topByVolume: number }> = {
  high: { scanSec: 10, topByVolume: 20 },
  medium: { scanSec: 20, topByVolume: 10 },
  low: { scanSec: 30, topByVolume: 2 },
  manual: { scanSec: 20, topByVolume: 10 },
};

/** Markets skipped for this many scans after a position in them closes. */
export const COOLDOWN_SCANS = 6;
