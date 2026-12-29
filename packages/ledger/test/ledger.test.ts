import { describe, expect, it } from "vitest";
import { GENESIS_HASH, open, seal, verify, type LedgerEvent, type SealedEntry } from "../src/index.js";

const event = (n: number): LedgerEvent => ({
  time: 1_700_000_000_000 + n, mode: "algo", kind: "fill", coin: "BTC", side: "long",
  title: { tr: `İşlem ${n}`, en: `Trade ${n}` }, reasons: [{ tr: "Gerekçe", en: "Reason" }],
  checks: [{ id: "rr", ok: true, value: "2.1", limit: "2" }], data: { price: "60030", n },
});
const chain = (n: number) => {
  const out: SealedEntry[] = [];
  for (let i = 1; i <= n; i++) out.push(seal(event(i), i, out.at(-1)?.hash ?? GENESIS_HASH));
  return { out, head: out.at(-1)?.hash ?? GENESIS_HASH };
};

describe("decision log chain", () => {
  it("verifies an untouched chain and an empty one", () => {
    const { out, head } = chain(5);
    expect(verify(out, head)).toEqual({ ok: true, entries: 5, head, brokenAt: null });
    expect(verify([], GENESIS_HASH).ok).toBe(true);
  });

  it("round-trips every field", () => {
    const s = seal(event(1), 1, GENESIS_HASH);
    expect(open(s)).toEqual({ ...event(1), seq: 1, prevHash: GENESIS_HASH, hash: s.hash });
  });

  it("covers reasons and checks: any edit breaks it at that entry", () => {
    for (const [from, to] of [["Reason", "Excuse"], ['"ok":true', '"ok":false'], ["60030", "50030"]] as const) {
      const { out, head } = chain(4);
      out[1] = { ...out[1]!, payload: out[1]!.payload.replace(from, to) };
      expect(verify(out, head)).toMatchObject({ ok: false, brokenAt: 2 });
    }
  });

  it("detects a re-hashed edit, a removed entry and a cut-off end", () => {
    const a = chain(4);
    a.out[1] = seal(event(99), 2, a.out[0]!.hash);
    expect(verify(a.out, a.head)).toMatchObject({ ok: false, brokenAt: 3 });
    const b = chain(4);
    expect(verify(b.out.filter((e) => e.seq !== 2), b.head)).toMatchObject({ ok: false, brokenAt: 2 });
    expect(verify(b.out.slice(0, 3), b.head)).toMatchObject({ ok: false, brokenAt: 4 });
  });
});
