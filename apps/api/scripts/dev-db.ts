/** Local PostgreSQL without Docker: `pnpm api:db` in one terminal, `pnpm api:dev` in another. Data stays in .data/pg. */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

const databaseDir = fileURLToPath(new URL("../../../.data/pg", import.meta.url));
const pg = new EmbeddedPostgres({
  databaseDir, port: 5433, user: "glance", password: "glance", persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => undefined,
});
const fresh = !existsSync(databaseDir);
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase("glance");
console.log("PostgreSQL: postgres://glance:glance@localhost:5433/glance (Ctrl+C to stop)");
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void pg.stop().then(() => process.exit(0)));
