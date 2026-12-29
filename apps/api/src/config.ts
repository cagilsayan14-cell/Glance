import { z } from "zod";

const rate = z.string().regex(/^0(\.\d+)?$/, "must be a fraction such as 0.00045");
const optional = z.string().trim().transform((v) => v || undefined).optional();

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(3001),
  DATABASE_URL: z.string().default("postgres://glance:glance@localhost:5433/glance"),
  /** Comma-separated origins allowed to call the API and to sign in, e.g. https://glance.vercel.app */
  WEB_ORIGINS: z.string().default("http://localhost:5173")
    .transform((v) => v.split(",").map((o) => new URL(o.trim()).origin)),
  HL_DATA_NETWORK: z.enum(["mainnet", "testnet"]).default("mainnet"),
  /** Real money is out of scope: "mainnet" is not a valid value, so the API refuses to start with it. */
  HL_EXEC_NETWORK: z.literal("testnet").default("testnet"),
  HL_TAKER_FEE: rate.default("0.00045"),
  /** HIP-3 markets charge more than the main DEX. */
  HL_HIP3_TAKER_FEE: rate.default("0.0009"),
  SLIPPAGE: rate.default("0.0005"),
  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-6"),
});

export type Config = z.infer<typeof schema>;
export const CONFIG = Symbol("CONFIG");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) throw new Error(`Invalid configuration:\n${z.prettifyError(r.error)}`);
  if (r.data.NODE_ENV === "production" && !env.DATABASE_URL) throw new Error("DATABASE_URL is required in production");
  return r.data;
}
