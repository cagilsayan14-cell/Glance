/* Personal risk settings, order sizing and the risk gate. Shared by the assistant and algo modes. */
(function () {
  const G = window.G, { T, B, fmt } = G;

  // ---------- Personal settings ----------
  // Starting values only: every field is editable and saved per user (balance is shared by all scopes).
  const KEY = "glance-risk-v1";
  const DEF = {
    user: { risk: 1, rr: 2, maxPos: 3, maxOpen: 3, stopAtr: 1.5 },
    hi: { risk: 2, rr: 1.5, maxPos: 5, maxOpen: 10, stopAtr: 1.5 },
    mid: { risk: 1, rr: 2, maxPos: 3, maxOpen: 3, stopAtr: 1.5 },
    lo: { risk: 0.5, rr: 2.5, maxPos: 2, maxOpen: 1, stopAtr: 1.5 },
  };
  // [min, max, decimals, arrow step]: these only keep the maths valid, they are not risk advice.
  const LIMITS = { balance: [1, 1e9, 2, 100], risk: [0.01, 100, 2, 0.1], rr: [0.1, 50, 1, 0.1], maxPos: [1, 100, 0, 1], maxOpen: [0.01, 100, 2, 0.5], stopAtr: [0.1, 20, 1, 0.1] };
  const LABELS = {
    balance: T("Bakiye (USDC)", "Balance (USDC)"),
    risk: T("İşlem başına risk (%)", "Risk per trade (%)"),
    maxOpen: T("Toplam açık risk (%)", "Total open risk (%)"),
    maxPos: T("En fazla pozisyon", "Max positions"),
    rr: T("Minimum R:R (1:x)", "Min R:R (1:x)"),
    stopAtr: T("Stop mesafesi (ort. mum aralığı ×)", "Stop distance (× candle range)"),
  };
  const clean = (k, v, fallback) => {
    const n = typeof v === "number" ? v : parseFloat(v), [lo, hi, d] = LIMITS[k];
    return Number.isFinite(n) ? +Math.min(hi, Math.max(lo, n)).toFixed(d) : fallback;
  };
  let mem = {};
  const load = () => { try { const v = JSON.parse(G.store.get(KEY)); if (v && typeof v === "object") return v; } catch {} return mem; };
  G.riskFor = (scope) => {
    const saved = load(), own = saved[scope] || {}, out = { balance: clean("balance", saved.balance, 10000) };
    for (const k in DEF[scope]) out[k] = clean(k, own[k], DEF[scope][k]);
    return out;
  };
  G.setRisk = (scope, k, v) => {
    const val = clean(k, v, G.riskFor(scope)[k]), saved = load();
    if (k === "balance") saved.balance = val; else saved[scope] = { ...saved[scope], [k]: val };
    mem = saved; G.store.set(KEY, JSON.stringify(saved));
    return val;
  };

  const note = (r) => {
    const per = fmt.money((r.balance * r.risk) / 100), total = fmt.money((r.balance * r.maxOpen) / 100), five = fmt.pr(Math.min(100, r.risk * 5));
    return T(`İşlem başına ${per} USDC, toplamda en fazla ${total} USDC risk. Art arda 5 zararın bakiyeye etkisi: yaklaşık ${five}. Stop-loss zorunludur.`,
      `${per} USDC risk per trade, ${total} USDC at most in total. Five losses in a row cost about ${five} of your balance. Stop required.`)
      + (r.maxOpen < r.risk ? ` <b class="down">${T("Toplam açık risk, işlem başına riskten küçük olduğu için hiçbir emir geçemez.", "Total open risk is below risk per trade: no order can pass.")}</b>` : "");
  };
  // Only the edited value and the note are repainted, so focus and pending clicks are not lost.
  G.riskEditor = (box, scope, onChange) => {
    const r = G.riskFor(scope);
    box.innerHTML = `<div class="risk-grid">${Object.keys(LABELS).map((k) => `<label>${LABELS[k]}<input type="number" inputmode="decimal" step="${LIMITS[k][3]}" data-k="${k}" value="${r[k]}"></label>`).join("")}</div><p class="faint pick-note">${note(r)}</p>`;
    box.querySelectorAll("[data-k]").forEach((el) => (el.onchange = () => {
      const k = el.dataset.k;
      r[k] = G.setRisk(scope, k, el.value); el.value = r[k];
      box.querySelector(".pick-note").innerHTML = note(r);
      onChange && onChange(k, r[k]);
    }));
  };

  // ---------- Order building ----------
  const SLIP = 0.0005;
  G.fill = (entry, side) => entry * (side === "long" ? 1 + SLIP : 1 - SLIP);
  G.avgRange = (candles, n = 14) => { const x = candles.slice(-n); return x.reduce((s, c) => s + (c.high - c.low), 0) / x.length; };
  G.targetFor = (o, rr) => { const fill = G.fill(o.entry, o.side); return fill + (fill - o.stop) * rr; };
  // Size comes from the person's own balance and risk %, with slippage included in the fill.
  G.buildOrder = ({ sym, side, entry, dist, rr }, lim) => {
    const stop = side === "long" ? entry - dist : entry + dist, fill = G.fill(entry, side);
    const riskUsd = (lim.balance * lim.risk) / 100, qty = riskUsd / Math.abs(fill - stop);
    return { sym, side, entry, fill, stop, target: G.targetFor({ side, entry, stop }, rr), qty, riskUsd, rr, notional: qty * fill };
  };

  // ---------- Risk gate ----------
  // Everything is recomputed from the order's prices and size; stored risk / R:R values are not trusted.
  const num = (v, d, loc) => new Intl.NumberFormat(loc, { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
  const both = (f) => B(f("tr-TR", true), f("en-US", false));
  const money = (v, loc) => num(v, Math.abs(v) < 100 ? 2 : 0, loc);
  G.riskGate = (o, lim, openCount, openRisk) => {
    const dir = o.side === "long" ? 1 : -1, fill = G.fill(o.entry, o.side);
    const dist = (fill - o.stop) * dir, gain = (o.target - fill) * dir;
    const risk = dist * o.qty, rr = gain / dist, total = openRisk + risk;
    const cap = (lim.balance * lim.risk) / 100, totalCap = (lim.balance * lim.maxOpen) / 100;
    const within = (v, max) => v > 0 && v <= max * (1 + 1e-9);
    const le = (ok) => (ok ? "≤" : ">");
    const stopOk = o.stop > 0 && dist > 0, targetOk = o.target > 0 && gain > 0;
    const rrOk = rr >= lim.rr - 1e-6, riskOk = within(risk, cap), totalOk = within(total, totalCap), posOk = openCount < lim.maxPos;
    const checks = [
      { id: "stop", ok: stopOk, text: stopOk ? B("Stop tanımlı", "Stop set") : B("Stop geçersiz", "Invalid stop") },
      { id: "target", ok: targetOk, text: targetOk ? B("Hedef geçerli", "Target valid") : B("Hedef geçersiz", "Invalid target") },
      { id: "rr", ok: rrOk, text: both((l) => `R:R 1:${num(rr, 1, l)} ${rrOk ? "≥" : "<"} 1:${num(lim.rr, 1, l)}`) },
      { id: "risk", ok: riskOk, text: both((l, tr) => `${tr ? "Risk (kayma dahil)" : "Risk (incl. slippage)"} ${money(risk, l)} ${le(riskOk)} ${money(cap, l)} USDC`) },
      { id: "total", ok: totalOk, text: both((l, tr) => `${tr ? "Toplam açık risk" : "Total open risk"} ${money(total, l)} ${le(totalOk)} ${money(totalCap, l)} USDC`) },
      { id: "pos", ok: posOk, text: B(`Açık pozisyon ${openCount}/${lim.maxPos}`, `Open positions ${openCount}/${lim.maxPos}`) },
    ];
    return checks;
  };
  G.gatePassed = (checks) => checks.every((c) => c.ok);
  G.gateLog = (checks) => checks.map((c) => (c.ok ? c.text : B("✕ " + c.text.tr, "✕ " + c.text.en)));
})();
