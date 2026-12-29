import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { averageRange, D, ema, ruleProposal } from "@glance/core";
import type { Candle, CandleInterval, LocalizedText, Market, PlanSettings, ProposalSource, Side } from "@glance/shared";
import { z } from "zod";

export interface ProposalInput {
  market: Market;
  interval: CandleInterval;
  candles: Candle[];
  higher: Candle[];
  settings: PlanSettings;
}

/** A suggestion is only a side, a stop, an optional target and reasons. Entry, size, leverage and the decision belong to the code. */
export type Suggestion =
  | { action: "propose"; side: Side; stop: string; target?: string; reasons: LocalizedText[] }
  | { action: "no_trade"; reasons: LocalizedText[] };

export interface ProposalProvider {
  readonly source: ProposalSource;
  suggest(input: ProposalInput): Promise<Suggestion>;
}
export const PROPOSAL_PROVIDER = Symbol("PROPOSAL_PROVIDER");

/** Used when no Anthropic key is configured. Always labelled "rules", never presented as AI. */
export class RuleProvider implements ProposalProvider {
  readonly source = "rules";
  async suggest({ market, candles, settings }: ProposalInput): Promise<Suggestion> {
    const { markPx, fundingHourly } = market.snapshot;
    return { action: "propose", ...ruleProposal({ candles, mark: markPx, fundingHourly, stopAtr: settings.stopAtr }) };
  }
}

const reason = z.object({ tr: z.string(), en: z.string() });
const answer = z.object({
  action: z.enum(["propose", "no_trade"]),
  side: z.enum(["long", "short"]).nullable().describe("null when action is no_trade"),
  stop: z.string().nullable().describe("Stop price as a plain decimal string, null when action is no_trade"),
  target: z.string().nullable().describe("Target price as a plain decimal string, null when action is no_trade"),
  reasons: z.array(reason).describe("2 to 5 short reasons, each in Turkish and English"),
});

const SYSTEM = `You are the analysis step of GLANCE, a paper-trading assistant for perpetual futures.
You receive one market's data as JSON and answer with a trade suggestion or no_trade. Your suggestion is not an order: deterministic code sets the entry at the current mark price, sizes the position, picks the leverage and runs a risk gate that can reject it. The user then approves or cancels.

- Base every claim on the numbers provided. Name the values you relied on. Do not mention news, sentiment or data you were not given.
- Put the stop where the trade idea is wrong: below the mark for a long, above it for a short. Set it from market structure and the average candle range. The user's preferred distance is stopAtr times the average range.
- Put the target on the other side of the mark, at a level the structure supports. |target - mark| divided by |mark - stop| must be clearly above minRr, because slippage counts against it. If no realistic target allows that, answer no_trade.
- no_trade is a good answer when the evidence is weak or conflicting.
- The last candle is still forming.
- fundingHourly is a fraction per hour; when positive, longs pay shorts.
- Write reasons for a beginner: one sentence each, plain words, no promises about the outcome.`;

const compact = (cs: Candle[], n: number) => cs.slice(-n).map((c) => [new Date(c.openTime).toISOString(), c.open, c.high, c.low, c.close, c.volume]);

export class AgentError extends Error {}

export class ClaudeProvider implements ProposalProvider {
  readonly source = "claude";
  constructor(private readonly client: Pick<Anthropic, "beta">, private readonly model: string) {}

  async suggest({ market, interval, candles, higher, settings }: ProposalInput): Promise<Suggestion> {
    const { instrument, snapshot } = market, closes = candles.map((c) => c.close), last = (n: number) => ema(closes, n).at(-1)!.toPrecision(8);
    const input = {
      coin: instrument.coin, markPrice: snapshot.markPx, change24hPct: snapshot.change24hPct, fundingHourly: snapshot.fundingHourly,
      openInterest: snapshot.openInterest, dayVolumeUsdc: snapshot.dayNtlVlm,
      plan: { horizon: settings.horizon, minRr: settings.minRr, stopAtr: settings.stopAtr },
      indicators: { ema20: last(20), ema50: last(50), averageRange14: averageRange(candles).toPrecision(8) },
      candleColumns: ["openTime", "open", "high", "low", "close", "volume"],
      interval, candles: compact(candles, 80), higherTimeframeCandles: compact(higher, 40),
    };
    let r;
    try {
      r = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: 16_000,
        system: SYSTEM,
        messages: [{ role: "user", content: JSON.stringify(input) }],
        output_config: { effort: "medium", format: zodOutputFormat(answer) },
        // If a safety classifier declines, the API retries on its recommended fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      }, { timeout: 120_000, maxRetries: 1 });
    } catch (err) {
      // parse() also throws when the JSON was cut short.
      throw new AgentError(err instanceof Anthropic.APIError ? `Claude API error ${err.status ?? "(connection)"}` : "Claude returned an unreadable answer");
    }
    if (r.stop_reason !== "end_turn" || !r.parsed_output) throw new AgentError(`No usable answer from Claude (${r.stop_reason})`);
    return check(answer.parse(r.parsed_output));
  }
}

const isPrice = (v: string | null): v is string => v !== null && /^\d+(\.\d+)?$/.test(v) && new D(v).gt(0);

function check(a: z.infer<typeof answer>): Suggestion {
  const reasons = a.reasons.slice(0, 5);
  if (a.action === "no_trade") return { action: "no_trade", reasons };
  if (!a.side || !isPrice(a.stop) || !isPrice(a.target)) throw new AgentError("Claude proposed a trade without valid prices");
  return { action: "propose", side: a.side, stop: a.stop, target: a.target, reasons };
}
