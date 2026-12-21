(function () {
  const { fmt, T, B, esc } = G;
  const $ = (s) => document.querySelector(s);

  // ---------- Profiles ----------
  // Profiles set pairs, timeframe and scan pace. Risk limits are personal (risk.js) and edited before start.
  let P, pick = null, manual = null;
  const build = () => {
    const byVol = G.COINS.map((c) => c.s);
    P = {
      hi: { name: T("Yüksek risk", "High risk"), art: "🔥", lvl: 4, desc: T("Kısa vadeli işlemler, geniş piyasa listesi.", "Short-term, wide market list, threshold 70."), pairsTxt: T("Hacme göre ilk 20", "Top 20 by volume"), pairs: byVol.slice(0, 20), tf: "15m", scanSec: 10, minScore: 70 },
      mid: { name: T("Orta risk", "Medium risk"), art: "⚖️", lvl: 3, desc: T("Birkaç gün süren işlemler, yüksek hacimli piyasalar.", "Swing trades on major markets."), pairsTxt: T("Hacme göre ilk 10", "Top 10 by volume"), pairs: byVol.slice(0, 10), tf: "1h", scanSec: 20, minScore: 75 },
      lo: { name: T("Düşük risk", "Low risk"), art: "🛡️", lvl: 2, desc: T("Yalnızca BTC ve ETH; uzun vadeli, seçici işlemler.", "BTC and ETH only, long-term, few trades."), pairsTxt: "BTC, ETH", pairs: ["BTC", "ETH"], tf: "4h", scanSec: 30, minScore: 80 },
      man: { name: T("Manuel", "Manual"), art: "🛠️", lvl: 0, desc: T("Piyasaları ve risk kurallarını kendin belirle.", "You pick the markets and the rules."), manual: true, scanSec: 20, minScore: 75 },
    };
  };
  const drawProfiles = () => {
    $("#profiles").innerHTML = Object.entries(P).map(([k, p]) => {
      const r = G.riskFor(k === "man" ? "user" : k);
      return `<button type="button" class="ptile pt-${k}" data-p="${k}">
        <span class="pt-art" aria-hidden="true">${p.art}</span>
        <span class="pt-name">${p.name}</span>
        <span class="pt-meter">${[1, 2, 3, 4].map((i) => `<i class="${i <= p.lvl ? "on" : ""}"></i>`).join("")}</span>
        <span class="pt-more">
          <span class="pt-desc">${p.desc}</span>
          <span class="pt-chips">${p.manual ? `<span>${T("Kendi kuralların", "Your rules")}</span>` : `<span>⏱ ${G.TF_LABEL[p.tf]}</span><span>⭐ ${p.minScore}+</span><span>🎯 ${p.pairsTxt}</span><span>💰 ${fmt.pr(r.risk)}</span><span>⚖️ ${fmt.rr(r.rr)}</span>`}</span>
          <span class="pt-go">${T("Seç ve yapılandır →", "Pick and tune →")}</span>
        </span></button>`;
    }).join("");
    $("#profiles").querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => openSheet(b.dataset.p)));
  };

  // ---------- Customisation sheet ----------
  const openSheet = (k) => {
    pick = k; const p = P[k];
    $("#sheet-head").innerHTML = `<span class="pt-art small" aria-hidden="true">${p.art}</span><div><h2 id="sheet-title">${p.name}</h2><p class="muted">${p.desc}</p></div>`;
    $("#picker").innerHTML = ""; $("#risk-box").innerHTML = ""; $("#sheet-pairs").innerHTML = "";
    if (p.manual) {
      manual = G.planPicker($("#picker"), { pairLimit: 16, value: { pairs: ["BTC", "SOL", "NVDA"], horizon: "swing" } });
    } else {
      $("#sheet-pairs").innerHTML = `<div class="pick-h">${T("Piyasalar", "Markets")} · ${G.TF_LABEL[p.tf]}</div><div class="pick-pairs">${p.pairs.map((s) => { const c = G.coin(s); return c ? `<span class="chip pick static">${G.logo(c)}${esc(s)}</span>` : ""; }).join("")}</div>`;
      G.riskEditor($("#risk-box"), k);
    }
    $("#sheet").hidden = false; document.body.classList.add("sheet-open");
    setTimeout(() => $("#start").focus(), 50);
  };
  const closeSheet = () => { $("#sheet").hidden = true; document.body.classList.remove("sheet-open"); };
  $("#back").onclick = closeSheet;
  $("#sheet").onclick = (e) => { if (e.target.id === "sheet") closeSheet(); };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#sheet").hidden) closeSheet(); });

  const cfg = () => {
    const r = G.riskFor(pick === "man" ? "user" : pick), base = { ...P[pick], ...r, rrTxt: `${T("en az", "min")} ${fmt.rr(r.rr)}` };
    return pick !== "man" ? base : { ...base, pairsTxt: manual.pairs.join(", "), pairs: manual.pairs, tf: G.HZ_TF[manual.horizon] };
  };

  // ---------- Engine ----------
  // Every scan scores all free markets with the same fixed rules and opens at most one position: the best setup, and
  // only if it clears the profile's score threshold. Max positions is a ceiling, never a target; no setup = no trade.
  let C, timer, sym, positions = [], history = [], bal = 0, cooldown = {}, scans = 0, scores = {}, best = null, busy = false;
  const CROWD_FUNDING = 0.0015; // funding in % per hour
  const HTF = { "15m": "1h", "1h": "4h", "4h": "1d", "1d": "1d" };
  const ema = (xs, n) => { const k = 2 / (n + 1); let e = xs[0]; const out = [e]; for (let i = 1; i < xs.length; i++) { e = xs[i] * k + e * (1 - k); out.push(e); } return out; };
  // Setup score, 0–100. Rules: higher-timeframe trend must agree; trend must be clear (EMA gap vs candle range);
  // entry must be a pullback near EMA20, not a chase; last closed candle must confirm; funding must not be crowded.
  const score = (c, data, htf) => {
    if (data.length < 60 || htf.length < 55) return null;
    const cl = data.map((d) => d.close), e20 = ema(cl, 20), e50 = ema(cl, 50), atr = G.avgRange(data);
    const h = htf.map((d) => d.close), h20 = ema(h, 20).at(-1), h50 = ema(h, 50).at(-1);
    const dir = e20.at(-1) > e50.at(-1) ? 1 : -1, side = dir > 0 ? "long" : "short";
    if ((h20 > h50 ? 1 : -1) !== dir) return { side, pts: 0, why: T("Üst zaman diliminde trend ters yönde", "Higher timeframe disagrees") };
    const gap = Math.abs(e20.at(-1) - e50.at(-1)) / atr;
    if (gap < 0.25) return { side, pts: 0, why: T("Belirgin bir trend yok", "No trend (choppy)") };
    const last = c.live ? c.p : cl.at(-1), ext = ((last - e20.at(-1)) * dir) / atr;
    if (ext > 1.5) return { side, pts: 0, why: T("Fiyat ortalamadan fazla uzaklaştı", "Price extended, no chasing") };
    if (ext < -1) return { side, pts: 0, why: T("Fiyat EMA20'nin ters tarafında", "Price on the wrong side of EMA20") };
    const k1 = data.at(-2), k0 = data.at(-3); // last closed candle and the one before it
    let pts = 15; // higher timeframe agrees
    pts += gap >= 1 ? 25 : gap >= 0.5 ? 20 : 10;
    pts += (e20.at(-1) - e20.at(-6)) * dir > 0 ? 15 : 0;
    pts += ext <= 0.8 ? 20 : 8;
    pts += (k1.close - k1.open) * dir > 0 && (k1.close - k0.close) * dir > 0 ? 15 : 0;
    const crowded = dir > 0 ? c.f > CROWD_FUNDING : c.f < -CROWD_FUNDING;
    pts += crowded ? -20 : 10;
    // Stop beyond the last 10-candle swing, at least stopAtr × range, at most 3 × range.
    const swing = dir > 0 ? Math.min(...data.slice(-10).map((d) => d.low)) : Math.max(...data.slice(-10).map((d) => d.high));
    const dist = Math.max(C.stopAtr * atr, Math.abs(last - swing) + 0.2 * atr);
    if (dist > 3 * atr) return { side, pts: 0, why: T("Stop mesafesi çok geniş", "Stop too far") };
    return { side, pts: Math.max(0, Math.min(100, pts)), dist, entry: last, barTime: data.at(-1).time };
  };
  const upnl = (p) => (p.side === "long" ? p.mark - p.fill : p.fill - p.mark) * p.qty;
  const openRisk = () => positions.reduce((s, p) => s + p.risk, 0);

  const start = () => {
    C = cfg(); closeSheet();
    sym = C.pairs[0]; positions = []; history = []; bal = C.balance; cooldown = {}; scans = 0; scores = {}; best = null; focus = null;
    document.body.classList.add("term-page"); $("#main").classList.add("term-main");
    $("#setup").hidden = true; $("#run").hidden = false;
    $("#run-title").textContent = `${P[pick].art} ${C.name} · ${G.dataMode === "live" ? T("canlı fiyat · sanal hesap", "live prices · paper account") : T("örnek veri · sanal hesap", "sample data · paper account")}`;
    G.log.add({ mode: "algo", kind: "info", sym: "—", side: "", title: B(`Algo başlatıldı · ${C.name}`, `Algo started · ${C.name}`), why: B(`${C.pairs.length} piyasa, bakiye ${C.balance} USDC, fırsat eşiği ${C.minScore}, R:R en az 1:${C.rr}, işlem başına risk %${C.risk}, en fazla ${C.maxPos} pozisyon.`, `${C.pairs.length} markets, balance ${C.balance} USDC, setup threshold ${C.minScore}, min R:R 1:${C.rr}, ${C.risk}% risk per trade, max ${C.maxPos} positions.`), checks: [B("Kişisel risk ayarları yüklendi", "Personal risk settings loaded"), B("Zorunlu stop-loss", "Stop required")] });
    drawAll(); drawGrid();
    timer = setInterval(scan, C.scanSec * 1000); setTimeout(scan, 800);
    window.scrollTo(0, 0);
  };
  const stop = () => {
    clearInterval(timer);
    G.log.add({ mode: "algo", kind: "info", sym: "—", side: "", title: B(`Algo durduruldu · ${C.name}`, `Algo stopped · ${C.name}`), why: B(`${positions.length} açık pozisyon stop ve hedef emirleriyle korunmaya devam ediyor.`, `${positions.length} open positions remain protected by their stop and target orders.`), checks: [B("Kullanıcı isteği", "User request")] });
    tiles.forEach((t) => t.ref && t.ref.remove()); tiles = [];
    document.body.classList.remove("term-page"); $("#main").classList.remove("term-main");
    $("#run").hidden = true; $("#setup").hidden = false; drawProfiles();
    G.toast(T("Algo durduruldu. Açık pozisyonların stop emirleri yerinde duruyor.", "Algo stopped. Stops on open positions stay in place."));
  };
  $("#start").onclick = start; $("#stop").onclick = stop;

  const close = (p, why, exit) => {
    const pnl = (p.side === "long" ? exit - p.fill : p.fill - exit) * p.qty;
    bal += pnl;
    positions = positions.filter((x) => x !== p);
    cooldown[p.sym] = scans + 6; // skip this market for the next six scans
    history.unshift({ ...p, exit, why, pnl, r: pnl / p.risk, closedAt: Date.now() });
    G.log.add({ mode: "algo", kind: pnl >= 0 ? "ok" : "no", sym: p.sym, side: p.side, title: B(`${C.name} · ${p.sym} ${why === "target" ? "hedef" : why === "stop" ? "stop" : "elle"} ile kapandı`, `${C.name} · ${p.sym} closed (${why})`), why: B(`Sonuç ${pnl.toFixed(2)} USDC (${(pnl / p.risk).toFixed(2)}R). Giriş puanı ${p.score}.`, `Result ${pnl.toFixed(2)} USDC (${(pnl / p.risk).toFixed(2)}R). Entry score ${p.score}.`), checks: [why === "target" ? B("Hedef emri doldu", "Target order filled") : why === "stop" ? B("Stop emri doldu", "Stop order filled") : B("Kullanıcı kapattı", "Closed by user")] });
    G.toast(`${pnl >= 0 ? "✅" : "🛑"} <b>${esc(p.sym)}</b> ${why === "target" ? T("hedefte kapandı", "hit target") : why === "stop" ? T("stopta kapandı", "hit stop") : T("kapatıldı", "closed")} · ${pnl >= 0 ? "+" : ""}${fmt.money(pnl)} USDC`);
    if (focus === p.sym) focus = null;
    drawAll(); drawGrid();
  };

  // Marks follow the live price every second; sample mode uses a small random walk (labelled as sample data).
  const mark = () => {
    if (!C || $("#run").hidden) return;
    positions.slice().forEach((p) => {
      const c = G.coin(p.sym);
      p.mark = G.dataMode === "live" && c ? c.p : p.mark * (1 + (Math.random() - 0.5) * 0.004);
      if ((p.side === "long" && p.mark <= p.stop) || (p.side === "short" && p.mark >= p.stop)) close(p, "stop", p.stop);
      else if ((p.side === "long" && p.mark >= p.target) || (p.side === "short" && p.mark <= p.target)) close(p, "target", p.target);
    });
    drawLive();
  };
  document.addEventListener("glance:tick", mark);
  setInterval(() => { if (G.dataMode !== "live") mark(); }, 1000);

  const scan = async () => {
    if (busy || positions.length >= C.maxPos) return;
    busy = true; scans++;
    try {
      const cands = [];
      for (const s of C.pairs) {
        const c = G.coin(s);
        if (!c || positions.some((p) => p.sym === s)) continue;
        const [data, htf] = await Promise.all([G.getCandles(s, C.tf), G.getCandles(s, HTF[C.tf], 300000)]);
        const r = score(c, data, htf);
        scores[s] = r;
        if (r && r.pts >= C.minScore && (cooldown[s] || 0) <= scans) cands.push({ s, r, data });
      }
      best = Object.entries(scores).filter(([s, r]) => r && !positions.some((p) => p.sym === s)).sort((a, b) => b[1].pts - a[1].pts)[0] || null;
      cands.sort((a, b) => b.r.pts - a.r.pts);
      for (const { s, r } of cands) {
        const lim = { ...C, balance: bal };
        const o = G.buildOrder({ sym: s, side: r.side, entry: r.entry, dist: r.dist, rr: C.rr }, lim);
        const checks = G.riskGate(o, lim, positions.length, openRisk());
        if (!G.gatePassed(checks)) continue;
        positions.push({ ...o, mark: o.fill, risk: o.riskUsd, openedAt: Date.now(), barTime: r.barTime, score: r.pts });
        G.log.add({ mode: "algo", kind: "ok", sym: s, side: r.side, title: B(`${C.name} · ${s} ${r.side} açıldı (puan: ${r.pts})`, `${C.name} · ${s} ${r.side} opened · score ${r.pts}`), why: B(`Giriş ${o.fill.toPrecision(6)}, stop ${o.stop.toPrecision(6)} (son 10 mumun ${r.side === "long" ? "dibinin altı" : "tepesinin üstü"}), hedef ${o.target.toPrecision(6)}. Üst zaman dilimi aynı yönde, EMA20'ye geri çekilmede giriş.`, `Entry ${o.fill.toPrecision(6)}, stop ${o.stop.toPrecision(6)} (beyond the 10-candle swing), target ${o.target.toPrecision(6)}. Higher timeframe agrees, entry on a pullback to EMA20.`), checks: G.gateLog(checks) });
        G.toast(`⚡ <b>${esc(s)}</b> ${r.side === "long" ? "LONG" : "SHORT"} · ${T("puan", "score")} ${r.pts}`);
        break;
      }
    } finally { busy = false; }
    drawAll(); drawGrid();
  };

  // ---------- Drawing ----------
  let tiles = [], focus = null;
  const dur = (ms) => { if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))}${T("sn", "s")}`; const m = Math.round(ms / 60000); return m < 60 ? `${m}${T("dk", "m")}` : m < 1440 ? `${Math.floor(m / 60)}${T("s", "h")} ${m % 60}${T("dk", "m")}` : `${Math.floor(m / 1440)}${T("g", "d")} ${Math.floor((m % 1440) / 60)}${T("s", "h")}`; };
  const sideTag = (s) => `<span class="side ${s}">${s === "long" ? "▲ LONG" : "▼ SHORT"}</span>`;
  const progress = (p) => Math.round(Math.max(0, Math.min(1, (p.mark - p.stop) / (p.target - p.stop))) * 100);
  const sc = (v) => `<span class="score ${v >= C.minScore ? "hi" : v >= C.minScore - 15 ? "mid" : ""}" title="${T("Fırsat puanı", "Setup score")}">${v}</span>`;

  const drawAll = () => { drawKpis(); drawWatch(); drawHist(); drawRisk(); };
  const drawLive = () => {
    drawKpis(); tiles.forEach(tileLive);
    $("#watch").querySelectorAll(".w-row").forEach((r) => { const c = G.coin(r.dataset.s); if (!c) return; r.querySelector("small").textContent = fmt.price(c.p); const e = r.querySelector(".w-chg"); e.textContent = fmt.pct(c.c, 2); e.className = "w-chg " + G.cls(c.c); });
  };
  const drawKpis = () => {
    const op = positions.reduce((s, p) => s + upnl(p), 0), real = history.reduce((s, h) => s + h.pnl, 0), wins = history.filter((h) => h.pnl > 0).length;
    $("#kpis").innerHTML = [
      [T("Bakiye", "Balance"), fmt.money(bal), ""], [T("Açık PnL", "Open PnL"), (op >= 0 ? "+" : "") + fmt.money(op), G.cls(op)],
      [T("Gerçekleşen PnL", "Realised"), (real >= 0 ? "+" : "") + fmt.money(real), G.cls(real)], [T("Pozisyon", "Positions"), `${positions.length}/${C.maxPos}`, ""],
      [T("Başarı oranı", "Win rate"), history.length ? Math.round((wins / history.length) * 100) + "%" : "—", ""],
    ].map(([k, v, c]) => `<div class="kpi2"><span>${k}</span><b class="${c}">${v}</b></div>`).join("");
  };
  const drawWatch = () => {
    $("#w-n").textContent = `${T("eşik", "min")} ${C.minScore}`;
    $("#watch").innerHTML = C.pairs.map((s) => {
      const c = G.coin(s); if (!c) return "";
      const open = positions.some((p) => p.sym === s), r = scores[s];
      return `<button type="button" class="w-row${open ? " open" : ""}${s === sym ? " sel" : ""}" data-s="${esc(s)}" title="${r && r.why ? esc(r.why) : ""}">${G.logo(c)}<span class="w-name"><b>${esc(s)}</b><small>${fmt.price(c.p)}</small></span><em class="w-chg ${G.cls(c.c)}">${fmt.pct(c.c, 2)}</em>${open ? `<span class="score open">●</span>` : r ? sc(r.pts) : `<span class="score">…</span>`}</button>`;
    }).join("");
    $("#watch").querySelectorAll(".w-row").forEach((b) => (b.onclick = () => {
      sym = b.dataset.s;
      if (positions.some((p) => p.sym === sym)) focus = focus === sym ? null : sym;
      drawWatch(); drawGrid();
    }));
  };

  // Chart grid: one tile per open position (up to 10), sized to fit; with no position, the selected market alone.
  const drawGrid = () => {
    const grid = $("#grid"), list = positions.length ? positions.map((p) => p.sym) : [sym];
    const key = list.join(",") + "|" + focus + "|" + positions.length;
    if (grid.dataset.key === key) return;
    grid.dataset.key = key;
    tiles.forEach((t) => t.ref && t.ref.remove()); tiles = [];
    const n = list.length, cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : 5;
    grid.style.setProperty("--cols", cols);
    grid.className = `chart-grid n${Math.min(n, 10)}${focus ? " has-focus" : ""}`;
    const order = focus ? [focus, ...list.filter((s) => s !== focus)] : list;
    grid.innerHTML = order.map((s) => {
      const p = positions.find((x) => x.sym === s), c = G.coin(s);
      return `<div class="ctile${p ? " " + p.side : " idle"}${focus === s ? " focus" : ""}" data-s="${esc(s)}" role="button" tabindex="0">
        <div class="t-head">${c ? G.logo(c) : ""}<b>${esc(s)}</b>${p ? sideTag(p.side) + sc(p.score) : `<span class="faint">${G.TF_LABEL[C.tf]}</span>`}<span class="t-pnl"></span>${p ? `<button type="button" class="t-x" data-close="${esc(s)}" aria-label="${T("Kapat", "Close")}">✕</button>` : ""}</div>
        <div class="t-body"><div class="t-chart"></div><div class="zones"></div>${p ? "" : `<div class="t-wait"><span class="radar" aria-hidden="true"></span>${scanText()}</div>`}</div>
        ${p ? `<div class="pc-bar"><span class="sl">SL</span><i></i><span class="tp">TP</span></div>` : ""}</div>`;
    }).join("");
    grid.querySelectorAll(".ctile").forEach((el) => {
      const s = el.dataset.s, p = positions.find((x) => x.sym === s);
      const t = { s, p, el, ref: G.chart(el.querySelector(".t-chart"), s, C.tf, p ? [[p.entry, "entry"], [p.stop, "stop"], [p.target, "target"]] : []) };
      tiles.push(t);
      t.ref.loaded.then(() => {
        if (t.ref.removed) return;
        const ts = t.ref.chart.timeScale(), nb = t.ref.series.data().length, small = n > 2 && focus !== s;
        t.ref.chart.applyOptions({ timeScale: { visible: !small }, rightPriceScale: { visible: !small || n <= 6 } });
        if (p) {
          ts.applyOptions({ rightOffset: small ? 12 : 20 }); requestAnimationFrame(() => { if (!t.ref.removed) ts.setVisibleLogicalRange({ from: nb - (small ? 50 : 110), to: nb + (small ? 12 : 20) }); });
          if (window.LightweightCharts.createSeriesMarkers) window.LightweightCharts.createSeriesMarkers(t.ref.series, [{ time: p.barTime, position: p.side === "long" ? "belowBar" : "aboveBar", color: getComputedStyle(document.body).getPropertyValue(p.side === "long" ? "--up" : "--down").trim(), shape: p.side === "long" ? "arrowUp" : "arrowDown", text: small ? "" : `${p.side.toUpperCase()} ${fmt.qty(p.qty)}` }]);
        }
        ts.subscribeVisibleLogicalRangeChange(() => tileLive(t));
        tileLive(t);
      });
      el.onclick = (e) => {
        const x = e.target.closest("[data-close]");
        if (x) { const q = positions.find((y) => y.sym === x.dataset.close); if (q) close(q, "manual", q.mark); return; }
        if (!p) return;
        focus = focus === s ? null : s; sym = s; drawWatch(); drawGrid();
      };
      el.onkeydown = (e) => { if (e.key === "Enter" && p) el.click(); };
    });
  };
  const scanText = () => best && best[1] ? `${T("Fırsat taranıyor", "Scanning")} · ${T("en yüksek puan", "best")} ${esc(best[0])} ${best[1].pts}/${C.minScore}` : `${T("Fırsat taranıyor", "Scanning for setups")} · ${T("eşik", "threshold")} ${C.minScore}`;
  // TP and SL zones and live PnL for one tile.
  const tileLive = (t) => {
    const p = t.p, z = t.el.querySelector(".zones"), pn = t.el.querySelector(".t-pnl");
    if (!p) { const w = t.el.querySelector(".t-wait"); if (w) w.innerHTML = `<span class="radar" aria-hidden="true"></span>${scanText()}`; return; }
    if (!positions.includes(p) || !t.ref || t.ref.removed) return;
    const u = upnl(p), r = u / p.risk;
    pn.className = "t-pnl " + G.cls(u);
    pn.innerHTML = `<b>${(u >= 0 ? "+" : "") + fmt.money(u)}</b><small>${(r >= 0 ? "+" : "") + r.toFixed(2)}R · ${dur(Date.now() - p.openedAt)}</small>`;
    const bar = t.el.querySelector(".pc-bar i"); if (bar) bar.style.left = progress(p) + "%";
    const s = t.ref.series, ts = t.ref.chart.timeScale(), W = t.el.querySelector(".t-body").clientWidth - (t.ref.chart.priceScale("right").width() || 0);
    const y = (v) => s.priceToCoordinate(v), x0 = Math.max(0, ts.timeToCoordinate(p.barTime) ?? 0);
    const box = (a, b, cls) => { const ya = y(a), yb = y(b); if (ya == null || yb == null) return ""; return `<div class="zone ${cls}" style="left:${x0}px;width:${Math.max(0, W - x0)}px;top:${Math.min(ya, yb)}px;height:${Math.abs(ya - yb)}px"></div>`; };
    z.innerHTML = box(p.fill, p.target, "tp") + box(p.fill, p.stop, "sl");
  };
  const drawHist = () => {
    const n = history.length, wins = history.filter((h) => h.pnl > 0), net = history.reduce((s, h) => s + h.pnl, 0);
    const avg = n ? history.reduce((s, h) => s + (h.closedAt - h.openedAt), 0) / n : 0;
    $("#hist-sum").innerHTML = [
      ["📊", T("İşlem", "Trades"), n], ["✅", T("Kâr", "Wins"), wins.length], ["🛑", T("Zarar", "Losses"), n - wins.length],
      ["💰", T("Net", "Net"), `<span class="${G.cls(net)}">${(net >= 0 ? "+" : "") + fmt.money(net)}</span>`], ["⏱", T("Ort. süre", "Avg time"), n ? dur(avg) : "—"],
    ].map(([i, k, v]) => `<div><i aria-hidden="true">${i}</i><span>${k}</span><b>${v}</b></div>`).join("");
    $("#hist").innerHTML = n ? history.map((h) => `<tr><td><b>${esc(h.sym)}</b></td><td>${sideTag(h.side)}</td><td class="num">${h.score}</td><td class="num">${fmt.price(h.fill)}</td><td class="num">${fmt.price(h.exit)}</td><td><span class="res ${h.why}">${h.why === "target" ? "🎯 TP" : h.why === "stop" ? "🛑 SL" : "✋ " + T("Manuel", "Manual")}</span></td><td class="num ${G.cls(h.pnl)}">${(h.pnl >= 0 ? "+" : "") + fmt.money(h.pnl)}</td><td class="num ${G.cls(h.r)}">${(h.r >= 0 ? "+" : "") + h.r.toFixed(2)}R</td><td class="num">${dur(h.closedAt - h.openedAt)}</td></tr>`).join("")
      : `<tr><td colspan="9" class="empty">${T("Henüz kapanan işlem yok.", "No closed trades yet.")}</td></tr>`;
  };
  const drawRisk = () => {
    const used = openRisk(), cap = (bal * C.maxOpen) / 100;
    $("#rbox").innerHTML = `<h3>${T("Risk", "Risk")}</h3><div class="usage">
      <div class="bar-row"><header><span>${T("Açık risk", "Open risk")}</span><b class="mono">${fmt.money(used)} / ${fmt.money(cap)}</b></header><div class="bar ${used / cap > 0.8 ? "warn" : ""}"><span style="width:${Math.min(100, (used / cap) * 100)}%"></span></div></div>
      <div class="bar-row"><header><span>${T("Pozisyon", "Positions")}</span><b class="mono">${positions.length} / ${C.maxPos}</b></header><div class="bar"><span style="width:${(positions.length / C.maxPos) * 100}%"></span></div></div></div>
      <ul class="gate-icons" style="margin-top:12px"><li><i>⭐</i>${T("Fırsat eşiği", "Setup threshold")} ${C.minScore}/100</li><li><i>💰</i>${fmt.pr(C.risk)} · ${fmt.money((bal * C.risk) / 100)} USDC</li><li><i>⚖️</i>${C.rrTxt}</li><li><i>⏱</i>${G.TF_LABEL[C.tf]} · ${T("her", "every")} ${C.scanSec}${T("sn", "s")}</li><li><i>🛑</i>${T("Zorunlu stop-loss", "Stop required")}</li></ul>
      <details class="rules"><summary>${T("Giriş kuralları", "Entry rules")}</summary><ul>
        <li>${T("Üst zaman dilimi (", "Higher timeframe (")}${G.TF_LABEL[HTF[C.tf]]}${T(") aynı yönde olmalı", ") must agree")} · 15</li>
        <li>${T("Trend gücü (EMA20–EMA50 farkı)", "Clear trend: EMA20–EMA50 gap")} · 10–25</li>
        <li>${T("EMA20 eğimi trendle aynı yönde", "EMA20 slopes with the trend")} · 15</li>
        <li>${T("Giriş, geri çekilmede yapılır", "Pullback entry, no chasing")} · 8–20</li>
        <li>${T("Son kapanan mum yönü teyit ediyor", "Last closed candle confirms")} · 15</li>
        <li>${T("Funding aşırı değil", "Funding not crowded")} · 10 / −20</li>
        <li>${T("Stop, son 10 mumun dip/tepe seviyesinin ötesinde", "Stop beyond the 10-candle swing")}</li></ul></details>`;
  };
  document.addEventListener("glance:theme", () => { if (!$("#run").hidden) { $("#grid").dataset.key = ""; drawGrid(); } });
  document.addEventListener("glance:data", () => { if (!$("#run").hidden) drawWatch(); });
  addEventListener("resize", () => { if (!$("#run").hidden) tiles.forEach(tileLive); });

  G.ready.then(() => { build(); drawProfiles(); });
})();
