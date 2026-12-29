import { createHash } from "node:crypto";
import type { LedgerEntry, LedgerVerification } from "@glance/shared";

/** Previous hash of the first entry. */
export const GENESIS_HASH = "0".repeat(64);

/**
 * What the database keeps for an entry: the exact text that was hashed. Entries are always read back from
 * this text, so what the user sees is what the hash covers, and no database type can change a byte of it.
 */
export interface SealedEntry {
  seq: number;
  payload: string;
  hash: string;
}

export type LedgerEvent = Omit<LedgerEntry, "seq" | "prevHash" | "hash">;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Seal an event as entry `seq`, chained to the previous entry's hash. */
export function seal(event: LedgerEvent, seq: number, prevHash: string): SealedEntry {
  const { time, mode, kind, coin, side, title, reasons, checks, data } = event;
  const payload = JSON.stringify({ seq, time, mode, kind, coin, side, title, reasons, checks, data, prevHash });
  return { seq, payload, hash: sha256(payload) };
}

export const open = (sealed: SealedEntry): LedgerEntry => ({ ...(JSON.parse(sealed.payload) as Omit<LedgerEntry, "hash">), hash: sealed.hash });

/**
 * Walk the chain from genesis. `head` is the latest hash stored outside the chain: it catches entries cut off
 * the end, which the chain alone cannot show.
 */
export function verify(entries: SealedEntry[], head: string): LedgerVerification {
  let prev = GENESIS_HASH;
  const broken = (seq: number): LedgerVerification => ({ ok: false, entries: entries.length, head: prev, brokenAt: seq });
  for (const [i, e] of entries.entries()) {
    const seq = i + 1;
    if (e.seq !== seq || sha256(e.payload) !== e.hash) return broken(seq);
    const body = open(e);
    if (body.seq !== seq || body.prevHash !== prev) return broken(seq);
    prev = e.hash;
  }
  return prev === head ? { ok: true, entries: entries.length, head, brokenAt: null } : broken(entries.length + 1);
}
