/**
 * API contract for plans, proposals, positions, the decision log and WebSocket events.
 * Money, prices and sizes are decimal strings, like everywhere else in GLANCE.
 */
import type { CandleInterval, Decimal, MarketSnapshot, TimestampMs } from "./index.js";

export type Side = "long" | "short";
export type Mode = "assistant" | "algo";
export type Horizon = "scalp" | "swing" | "position";
/** Which set of settings applies: the Assistant plan, one of the algo profiles, or the manual algo plan. */
export type PlanScope = "assistant" | "high" | "medium" | "low" | "manual";
export type AlgoProfile = Exclude<PlanScope, "assistant">;

/** Text stored in both UI languages. */
export interface LocalizedText {
  tr: string;
  en: string;
}

export interface PlanSettings {
  /** Exchange coin ids, e.g. "BTC" or "xyz:NVDA". Empty = the profile's default list. */
  pairs: string[];
  horizon: Horizon;
  /** Minimum reward-to-risk, e.g. "2" for 1:2. */
  minRr: Decimal;
  /** Risk per trade, % of balance. */
  riskPct: Decimal;
  /** Total open risk, % of balance. */
  maxOpenRiskPct: Decimal;
  maxPositions: number;
  maxLeverage: number;
  /** Stop distance as a multiple of the average candle range. */
  stopAtr: Decimal;
  /** Algo only: minimum setup score (0–100). */
  minScore: number;
}

export interface Plan {
  scope: PlanScope;
  settings: PlanSettings;
  updatedAt: TimestampMs;
}

export type GateCheckId =
  | "size" | "stop" | "target" | "rr" | "risk" | "total_risk" | "positions" | "leverage" | "liquidation" | "margin";

/** One risk gate rule with the two numbers that were compared. The UI turns the id into text. */
export interface GateCheck {
  id: GateCheckId;
  ok: boolean;
  value: Decimal;
  limit: Decimal;
}

/** An order after rounding to the instrument's rules. */
export interface OrderDraft {
  coin: string;
  side: Side;
  leverage: number;
  /** Mark price when the order was built. */
  entry: Decimal;
  /** Worst accepted fill (entry plus slippage). All checks use this price. */
  expectedFill: Decimal;
  stop: Decimal;
  target: Decimal;
  size: Decimal;
  notional: Decimal;
  margin: Decimal;
  liquidationPrice: Decimal;
  estimatedFees: Decimal;
  /** Loss at the stop, fees included. */
  risk: Decimal;
  rr: Decimal;
}

export type ProposalStatus = "pending" | "blocked" | "approved" | "cancelled" | "expired";
/** Who made the proposal. "rules" must be shown as rule-based in the UI, never as AI. */
export type ProposalSource = "claude" | "rules";

export interface Proposal {
  id: string;
  status: ProposalStatus;
  source: ProposalSource;
  horizon: Horizon;
  order: OrderDraft;
  /** "blocked" proposals failed at least one of these. */
  checks: GateCheck[];
  reasons: LocalizedText[];
  createdAt: TimestampMs;
  expiresAt: TimestampMs;
}

/** The provider looked at the market and found nothing to trade. */
export interface NoTrade {
  status: "no_trade";
  source: ProposalSource;
  coin: string;
  reasons: LocalizedText[];
}

export type CloseReason = "stop" | "target" | "manual" | "liquidation";

export interface Position {
  id: string;
  mode: Mode;
  venue: "paper";
  coin: string;
  side: Side;
  size: Decimal;
  leverage: number;
  entryPrice: Decimal;
  stop: Decimal;
  target: Decimal;
  margin: Decimal;
  liquidationPrice: Decimal;
  risk: Decimal;
  /** Net funding so far; negative = paid. */
  funding: Decimal;
  fees: Decimal;
  score: number | null;
  status: "open" | "closed";
  openedAt: TimestampMs;
  /** Live mark and unrealised P&L; null when closed or when there is no fresh price. */
  markPrice: Decimal | null;
  unrealizedPnl: Decimal | null;
  exitPrice: Decimal | null;
  closeReason: CloseReason | null;
  /** Net of fees and funding. */
  realizedPnl: Decimal | null;
  closedAt: TimestampMs | null;
}

export interface Account {
  balance: Decimal;
  /** Margin locked by open positions. */
  marginUsed: Decimal;
  available: Decimal;
  openRisk: Decimal;
  openPositions: number;
}

export type AlgoStatus = "running" | "stopped" | "halted";

export interface AlgoScore {
  coin: string;
  side: Side;
  points: number;
  why: LocalizedText | null;
}

export interface AlgoState {
  status: AlgoStatus;
  profile: AlgoProfile | null;
  settings: PlanSettings | null;
  interval: CandleInterval | null;
  startedAt: TimestampMs | null;
  lastScanAt: TimestampMs | null;
  haltReason: string | null;
  scores: AlgoScore[];
}

export type LedgerKind =
  | "proposal" | "no_trade" | "rejection" | "approval" | "cancel" | "fill" | "funding" | "close"
  | "algo_start" | "algo_stop" | "algo_halt" | "account_reset";

export interface LedgerEntry {
  seq: number;
  time: TimestampMs;
  mode: Mode;
  kind: LedgerKind;
  coin: string | null;
  side: Side | null;
  title: LocalizedText;
  reasons: LocalizedText[];
  checks: GateCheck[];
  /** Numbers behind the entry (prices, size, P&L, ids). */
  data: Record<string, string | number | null>;
  prevHash: string;
  hash: string;
}

export interface LedgerVerification {
  ok: boolean;
  entries: number;
  head: string;
  /** First broken entry when ok is false. */
  brokenAt: number | null;
}

/** Client → server. Prices are public; the user's own events need auth first. */
export type WsClientMessage = { type: "auth"; token: string } | { type: "ping" };

/** Server → client. */
export type WsServerMessage =
  | { type: "prices"; time: TimestampMs; markets: Pick<MarketSnapshot, "coin" | "markPx" | "change24hPct" | "fundingHourly">[] }
  | { type: "authenticated"; address: string }
  | { type: "positions"; account: Account; positions: Position[] }
  | { type: "algo"; state: AlgoState }
  | { type: "ledger"; entry: LedgerEntry }
  | { type: "pong" }
  | { type: "error"; message: string };
