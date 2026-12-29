import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import pg from "pg";
import { CONFIG, type Config } from "./config.js";

/** Anything that can run a query: the pool, or the client of an open transaction. */
export interface Queryable {
  query<R extends pg.QueryResultRow>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}

@Injectable()
export class Db implements Queryable, OnApplicationShutdown {
  private readonly log = new Logger(Db.name);
  private readonly pool: pg.Pool;

  constructor(@Inject(CONFIG) config: Config) {
    this.pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
    // An idle connection can drop at any time (managed databases do this); the pool replaces it.
    this.pool.on("error", (err) => this.log.warn(`Idle database connection lost: ${err.message}`));
  }

  query<R extends pg.QueryResultRow>(text: string, params?: unknown[]) {
    return this.pool.query<R>(text, params);
  }

  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch((e: Error) => { broken = e; });
      throw err;
    } finally {
      client.release(broken);
    }
  }

  /** Apply the .sql files in db/migrations that have not run yet, in name order. */
  async migrate(dir: string): Promise<void> {
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    await this.tx(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(491492)"); // two instances may boot at the same time
      await q.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      const done = new Set((await q.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
      for (const f of files.filter((x) => !done.has(x))) {
        await q.query(await readFile(join(dir, f), "utf8"));
        await q.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
        this.log.log(`Applied migration ${f}`);
      }
    });
  }

  onApplicationShutdown() {
    return this.pool.end();
  }
}
