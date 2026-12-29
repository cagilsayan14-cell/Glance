/** Real PostgreSQL for the tests: TEST_DATABASE_URL if set (CI), otherwise a throwaway local server. */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { GlobalSetupContext } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext { databaseUrl: string }
}

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

export default async function setup({ provide }: GlobalSetupContext) {
  if (process.env.TEST_DATABASE_URL) return provide("databaseUrl", process.env.TEST_DATABASE_URL);
  const dir = await mkdtemp(join(tmpdir(), "glance-pg-")), port = await freePort();
  const pg = new EmbeddedPostgres({ databaseDir: join(dir, "data"), port, user: "glance", password: "glance", persistent: true, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => undefined });
  await pg.initialise();
  await pg.start();
  provide("databaseUrl", `postgres://glance:glance@localhost:${port}/postgres`);
  return async () => { await pg.stop(); await rm(dir, { recursive: true, force: true, maxRetries: 5 }); };
}
