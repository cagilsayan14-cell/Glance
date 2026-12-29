import { Inject, Injectable } from "@nestjs/common";
import { open, seal, verify, type LedgerEvent, type SealedEntry } from "@glance/ledger";
import type { LedgerEntry, LedgerVerification } from "@glance/shared";
import { Db, type Queryable } from "../db.js";

export type NewEntry = Pick<LedgerEvent, "mode" | "kind" | "title"> & Partial<LedgerEvent>;

/** One hash chain per user, stored in `ledger`, with its head on the account row. */
@Injectable()
export class LedgerService {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** Append inside the caller's transaction, so a decision and its log entry are saved together or not at all. */
  async append(q: Queryable, userId: string, e: NewEntry): Promise<LedgerEntry> {
    const { rows: [a] } = await q.query<{ ledger_seq: number; ledger_head: string }>(
      "SELECT ledger_seq, ledger_head FROM accounts WHERE user_id = $1 FOR UPDATE", [userId]);
    const sealed = seal({ time: Date.now(), coin: null, side: null, reasons: [], checks: [], data: {}, ...e }, a!.ledger_seq + 1, a!.ledger_head);
    await q.query("INSERT INTO ledger (user_id, seq, payload, hash) VALUES ($1, $2, $3, $4)", [userId, sealed.seq, sealed.payload, sealed.hash]);
    await q.query("UPDATE accounts SET ledger_seq = $2, ledger_head = $3 WHERE user_id = $1", [userId, sealed.seq, sealed.hash]);
    return open(sealed);
  }

  /** Newest first. */
  async list(userId: string, limit: number, before?: number): Promise<LedgerEntry[]> {
    const { rows } = await this.db.query<SealedEntry>(
      "SELECT seq, payload, hash FROM ledger WHERE user_id = $1 AND ($3::int IS NULL OR seq < $3) ORDER BY seq DESC LIMIT $2", [userId, limit, before ?? null]);
    return rows.map(open);
  }

  verify(userId: string): Promise<LedgerVerification> {
    // Head and entries must come from the same moment, or an append in between would look like tampering.
    return this.db.tx((q) => this.verifyIn(q, userId));
  }

  async verifyIn(q: Queryable, userId: string): Promise<LedgerVerification> {
    const { rows: [a] } = await q.query<{ ledger_head: string }>("SELECT ledger_head FROM accounts WHERE user_id = $1 FOR UPDATE", [userId]);
    // shortcut: reads the whole chain; fine for thousands of entries, add verified checkpoints beyond that.
    const { rows } = await q.query<SealedEntry>("SELECT seq, payload, hash FROM ledger WHERE user_id = $1 ORDER BY seq", [userId]);
    return verify(rows, a!.ledger_head);
  }
}
