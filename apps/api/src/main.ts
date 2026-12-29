import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
// src/ and dist/ are equally deep, so this works for `tsx src/main.ts` and `node dist/main.js`.
await createApp(config, fileURLToPath(new URL("../../../db/migrations", import.meta.url)));
console.log(`GLANCE API on port ${config.PORT} · data: Hyperliquid ${config.HL_DATA_NETWORK} · orders: paper · agent: ${config.ANTHROPIC_API_KEY ? config.ANTHROPIC_MODEL : "rules (no ANTHROPIC_API_KEY)"}`);
