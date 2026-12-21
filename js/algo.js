(function () {
  const { fmt, T, B, esc } = G;
  const $ = (s) => document.querySelector(s);

  // ---------- Profiles ----------
  // Profiles set pairs, timeframe and scan pace. Risk limits are personal (risk.js) and edited before start.
  let P, pick = null, manual = null;
  const build = () => {
    const byVol = G.COINS.map((c) => c.s);
    P = {
      hi: { name: T("Yüksek risk", "High risk"), art: "🔥", lvl: 4, desc: T("Kısa vade, çok piyasa, sık fırsat.", "Short-term, many markets, frequent setups."), pairsTxt: T("Hacimde ilk 20", "Top 20 by volume"), pairs: byVol.slice(0, 20), tf: "15m", scanSec: 8 },
      mid: { name: T("Orta risk", "Medium risk"), art: "⚖️", lvl: 3, desc: T("Swing işlemler, büyük piyasalar.", "Swing trades on major markets."), pairsTxt: T("Hacimde ilk 10", "Top 10 by volume"), pairs: byVol.slice(0, 10), tf: "1h", scanSec: 15 },
      lo: { name: T("Düşük risk", "Low risk"), art: "🛡️", lvl: 2, desc: T("Sadece BTC ve ETH, uzun vade, az işlem.", "BTC and ETH only, long-term, few trades."), pairsTxt: "BTC, ETH", pairs: ["BTC", "ETH"], tf: "4h", scanSec: 30 },
      man: { name: T("Manuel", "Manual"), art: "🛠️", lvl: 0, desc: T("Piyasaları ve kuralları sen seç.", "You pick the markets and the rules."), manual: true, scanSec: 15 },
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
          <span class="pt-chips">${p.manual ? `<span>${T("Senin kuralların", "Your rules")}</span>` : `<span>⏱ ${G.TF_LABEL[p.tf]}</span><span>🎯 ${p.pairsTxt}</span><span>💰 ${fmt.pr(r.risk)}</span><span>⚖️ ${fmt.rr(r.rr)}</span>`}</span>
          <span class="pt-go">${T("Seç ve ayarla →", "Pick and tune →")}</span>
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
  // A scan every few seconds (by profile), one market at a time in a fixed order. A position opens only when the
  // trend rule gives a side and the risk gate passes. No random choices; prices are the live Hyperliquid prices.
  let C, timer, sym, positions = [], history = [], bal = 0, chartRef = null, scanI = 0, cooldown = {}, scans = 0;
  const MA_FAST = 20, MA_SLOW = 50, CROWD_FUNDING = 0.0015; // funding in % per hour
  const ma = (d, n) => d.slice(-n).reduce((s, x) => s + x.close, 0) / Math.min(n, d.length);
  const signal = (c, data) => {
    if (data.length < MA_SLOW) return null;
    const last = c.live ? c.p : data.at(-1).close, f = ma(data, MA_FAST), s = ma(data, MA_SLOW);
    if (last > f && f > s && c.f <= CROWD_FUNDING) return "long";
    if (last < f && f < s) return "short";
    return null;
  };
  const upnl = (p) => (p.side === "long" ? p.mark - p.fill : p.fill - p.mark) * p.qty;
  const openRisk = () => positions.reduce((s, p) => s + p.risk, 0);

  const start = () => {
    C = cfg(); closeSheet();
    sym = C.pairs[0]; positions = []; history = []; bal = C.balance; scanI = 0; cooldown = {}; scans = 0;
    document.body.classList.add("term-page"); $("#main").classList.add("term-main");
    $("#setup").hidden = true; $("#run").hidden = false;
    $("#run-title").textContent = `${P[pick].art} ${C.name} · ${G.dataMode === "live" ? T("canlı fiyat · paper", "live prices · paper") : T("örnek veri · paper", "sample data · paper")}`;
    G.log.add({ mode: "algo", kind: "info", sym: "—", side: "", title: B(`Algo başlatıldı · ${C.name}`, `Algo started · ${C.name}`), why: B(`${C.pairs.length} piyasa, bakiye ${C.balance} USDC, R:R en az 1:${C.rr}, işlem başına risk %${C.risk}, toplam açık risk en fazla %${C.maxOpen}, en fazla ${C.maxPos} pozisyon.`, `${C.pairs.length} markets, balance ${C.balance} USDC, min R:R 1:${C.rr}, ${C.risk}% risk per trade, max ${C.maxOpen}% total open risk, max ${C.maxPos} positions.`), checks: [B("Kişisel risk ayarları yüklendi", "Personal risk settings loaded"), B("Stop zorunlu", "Stop required")] });
    drawAll(); drawChart();
    timer = setInterval(scan, C.scanSec * 1000); setTimeout(scan, 800);
    window.scrollTo(0, 0);
  };
  const stop = () => {
    clearInterval(timer);
    G.log.add({ mode: "algo", kind: "info", sym: "—", side: "", title: B(`Algo durduruldu · ${C.name}`, `Algo stopped · ${C.name}`), why: B(`${positions.length} açık pozisyon stop ve hedef emirleriyle korunmaya devam ediyor.`, `${positions.length} open positions remain protected by their stop and target orders.`), checks: [B("Kullanıcı isteği", "User request")] });
    document.body.classList.remove("term-page"); $("#main").classList.remove("term-main");
    $("#run").hidden = true; $("#setup").hidden = false; drawProfiles();
    G.toast(T("Algo durduruldu. Açık pozisyonların stopları yerinde.", "Algo stopped. Stops on open positions stay in place."));
  };
  $("#start").onclick = start; $("#stop").onclick = stop;

  const close = (p, why, exit) => {
    const pnl = (p.side === "long" ? exit - p.fill : p.fill - exit) * p.qty;
    bal += pnl;
    positions = positions.filter((x) => x !== p);
    cooldown[p.sym] = scans + 3; // skip this market for the next three scans
    history.unshift({ ...p, exit, why, pnl, r: pnl / p.risk, closedAt: Date.now() });
    G.log.add({ mode: "algo", kind: pnl >= 0 ? "ok" : "no", sym: p.sym, side: p.side, title: B(`${C.name} · ${p.sym} ${why === "target" ? "hedef" : why === "stop" ? "stop" : "elle"} ile kapandı`, `${C.name} · ${p.sym} closed (${why})`), why: B(`Sonuç ${pnl.toFixed(2)} USDC (${(pnl / p.risk).toFixed(2)}R).`, `Result ${pnl.toFixed(2)} USDC (${(pnl / p.risk).toFixed(2)}R).`), checks: [why === "target" ? B("Hedef emri doldu", "Target order filled") : why === "stop" ? B("Stop emri doldu", "Stop order filled") : B("Kullanıcı kapattı", "Closed by user")] });
    G.toast(`${pnl >= 0 ? "✅" : "🛑"} <b>${esc(p.sym)}</b> ${why === "target" ? T("hedefte kapandı", "hit target") : why === "stop" ? T("stopta kapandı", "hit stop") : T("kapatıldı", "closed")} · ${pnl >= 0 ? "+" : ""}${fmt.money(pnl)} USDC`);
    if (p.sym === sym) drawChart();
    drawAll();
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
    scans++;
    for (let i = 0; i < C.pairs.length; i++) {
      const s = C.pairs[scanI++ % C.pairs.length], c = G.coin(s);
      if (!c || positions.some((p) => p.sym === s) || (cooldown[s] || 0) > scans) continue;
      if (positions.length >= C.maxPos) return;
      const data = await G.getCandles(s, C.tf), side = signal(c, data);
      if (!side) return; // one market per scan: no setup this time
      const lim = { ...C, balance: bal }, entry = c.live ? c.p : data.at(-1).close;
      const o = G.buildOrder({ sym: s, side, entry, dist: G.avgRange(data) * C.stopAtr, rr: C.rr }, lim);
      const checks = G.riskGate(o, lim, positions.length, openRisk());
      if (!G.gatePassed(checks)) return;
      const p = { ...o, mark: o.fill, risk: o.riskUsd, openedAt: Date.now(), barTime: data.at(-1).time };
      positions.push(p);
      G.log.add({ mode: "algo", kind: "ok", sym: s, side, title: B(`${C.name} · ${s} ${side} açıldı`, `${C.name} · ${s} ${side} opened`), why: B(`Giriş ${o.fill.toPrecision(6)}, stop ${o.stop.toPrecision(6)}, hedef ${o.target.toPrecision(6)}. Trend kuralı: fiyat ${MA_FAST} ve ${MA_SLOW} mum ortalamalarının ${side === "long" ? "üstünde" : "altında"}.`, `Entry ${o.fill.toPrecision(6)}, stop ${o.stop.toPrecision(6)}, target ${o.target.toPrecision(6)}. Trend rule: price ${side === "long" ? "above" : "below"} its ${MA_FAST}/${MA_SLOW}-candle averages.`), checks: G.gateLog(checks) });
      G.toast(`⚡ <b>${esc(s)}</b> ${side === "long" ? "LONG" : "SHORT"} · ${T("risk", "risk")} ${fmt.money(o.riskUsd)} USDC`);
      sym = s; drawChart(); drawAll();
      return;
    }
  };

  // ---------- Drawing ----------
  const dur = (ms) => { if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))}${T("sn", "s")}`; const m = Math.round(ms / 60000); return m < 60 ? `${m}${T("dk", "m")}` : m < 1440 ? `${Math.floor(m / 60)}${T("s", "h")} ${m % 60}${T("dk", "m")}` : `${Math.floor(m / 1440)}${T("g", "d")} ${Math.floor((m % 1440) / 60)}${T("s", "h")}`; };
  const sideTag = (s) => `<span class="side ${s}">${s === "long" ? "▲ LONG" : "▼ SHORT"}</span>`;
  const progress = (p) => { const span = p.target - p.stop, k = Math.max(0, Math.min(1, (p.mark - p.stop) / span)); return Math.round(k * 100); };

  const drawAll = () => { drawKpis(); drawWatch(); drawStrip(); drawHist(); drawRisk(); };
  const drawLive = () => { drawKpis(); drawStrip(true); drawZones(); $("#watch").querySelectorAll(".w-row").forEach((r) => { const c = G.coin(r.dataset.s); if (!c) return; r.querySelector("small").textContent = fmt.price(c.p); const e = r.querySelector(".w-chg"); e.textContent = fmt.pct(c.c, 2); e.className = "w-chg " + G.cls(c.c); }); };
  const drawKpis = () => {
    const op = positions.reduce((s, p) => s + upnl(p), 0), real = history.reduce((s, h) => s + h.pnl, 0), wins = history.filter((h) => h.pnl > 0).length;
    $("#kpis").innerHTML = [
      [T("Bakiye", "Balance"), fmt.money(bal), ""], [T("Açık PnL", "Open PnL"), (op >= 0 ? "+" : "") + fmt.money(op), G.cls(op)],
      [T("Gerçekleşen", "Realised"), (real >= 0 ? "+" : "") + fmt.money(real), G.cls(real)], [T("Pozisyon", "Positions"), `${positions.length}/${C.maxPos}`, ""],
      [T("Kazanma", "Win rate"), history.length ? Math.round((wins / history.length) * 100) + "%" : "—", ""],
    ].map(([k, v, c]) => `<div class="kpi2"><span>${k}</span><b class="${c}">${v}</b></div>`).join("");
  };
  const drawWatch = () => {
    $("#w-n").textContent = `${C.pairs.length}`;
    $("#watch").innerHTML = C.pairs.map((s) => {
      const c = G.coin(s); if (!c) return "";
      const open = positions.find((p) => p.sym === s), wait = (cooldown[s] || 0) > scans;
      return `<button type="button" class="w-row${s === sym ? " sel" : ""}" data-s="${esc(s)}">${G.logo(c)}<span class="w-name"><b>${esc(s)}</b><small>${fmt.price(c.p)}</small></span><em class="w-chg ${G.cls(c.c)}">${fmt.pct(c.c, 2)}</em><i class="w-st ${open ? "open" : wait ? "wait" : ""}" title="${open ? T("açık", "open") : wait ? T("bekleme", "cooldown") : T("taranıyor", "scanning")}"></i></button>`;
    }).join("");
    $("#watch").querySelectorAll(".w-row").forEach((b) => (b.onclick = () => { sym = b.dataset.s; drawWatch(); drawChart(); drawStrip(); }));
  };
  const drawStrip = (liveOnly) => {
    const box = $("#pos-strip");
    if (!positions.length) { box.innerHTML = `<div class="pos-empty"><span class="radar" aria-hidden="true"></span>${T("Kurulum aranıyor", "Scanning for setups")} · ${T("her", "every")} ${C.scanSec}${T("sn", "s")}</div>`; return; }
    if (liveOnly && box.children.length === positions.length && box.querySelector(".pcard")) {
      positions.forEach((p) => { const el = box.querySelector(`[data-s="${CSS.escape(p.sym)}"]`); if (!el) return; const u = upnl(p); el.querySelector(".pc-pnl").textContent = (u >= 0 ? "+" : "") + fmt.money(u); el.querySelector(".pc-pnl").className = "pc-pnl " + G.cls(u); el.querySelector(".pc-bar i").style.left = progress(p) + "%"; });
      return;
    }
    box.innerHTML = positions.map((p) => { const u = upnl(p), c = G.coin(p.sym); return `<button type="button" class="pcard ${p.side}${p.sym === sym ? " sel" : ""}" data-s="${esc(p.sym)}">
      <span class="pc-top">${c ? G.logo(c) : ""}<b>${esc(p.sym)}</b>${sideTag(p.side)}</span>
      <span class="pc-pnl ${G.cls(u)}">${(u >= 0 ? "+" : "") + fmt.money(u)}</span>
      <span class="pc-bar" title="stop → ${T("hedef", "target")}"><span class="sl">SL</span><i style="left:${progress(p)}%"></i><span class="tp">TP</span></span>
      <span class="pc-x" data-close="${esc(p.sym)}" role="button" aria-label="${T("Kapat", "Close")}">✕</span></button>`; }).join("");
    box.querySelectorAll(".pcard").forEach((b) => (b.onclick = (e) => {
      const x = e.target.closest("[data-close]");
      if (x) { const p = positions.find((q) => q.sym === x.dataset.close); if (p) close(p, "manual", p.mark); return; }
      sym = b.dataset.s; drawChart(); drawStrip(); drawWatch();
    }));
  };
  const drawChart = () => {
    const c = G.coin(sym), p = positions.find((x) => x.sym === sym);
    $("#c-head").innerHTML = c ? `${G.logo(c)} ${esc(c.s)} ${p ? sideTag(p.side) : ""}` : "";
    $("#c-tf").textContent = G.TF_LABEL[C.tf];
    if (chartRef) chartRef.remove();
    const box = $("#chart"), keep = [$("#zones"), $("#pnl-badge")];
    chartRef = G.chart(box, sym, C.tf, p ? [[p.entry, "entry"], [p.stop, "stop"], [p.target, "target"]] : []);
    keep.forEach((el) => box.append(el));
    chartRef.loaded.then(() => {
      if (p && window.LightweightCharts.createSeriesMarkers) {
        window.LightweightCharts.createSeriesMarkers(chartRef.series, [{ time: p.barTime, position: p.side === "long" ? "belowBar" : "aboveBar", color: p.side === "long" ? "#21e38b" : "#ff4f6d", shape: p.side === "long" ? "arrowUp" : "arrowDown", text: `${p.side.toUpperCase()} ${fmt.qty(p.qty)}` }]);
      }
      const ts = chartRef.chart.timeScale();
      if (p) { ts.applyOptions({ rightOffset: 24 }); const n = chartRef.series.data().length; ts.setVisibleLogicalRange({ from: n - 120, to: n + 24 }); }
      ts.subscribeVisibleLogicalRangeChange(drawZones);
      drawZones();
    });
  };
  // TP and SL zones drawn over the chart from the entry candle to the right edge.
  const drawZones = () => {
    const z = $("#zones"), badge = $("#pnl-badge"), p = positions.find((x) => x.sym === sym);
    if (!p || !chartRef || chartRef.removed) { z.innerHTML = ""; badge.hidden = true; return; }
    const s = chartRef.series, ts = chartRef.chart.timeScale(), W = $("#chart").clientWidth - chartRef.chart.priceScale("right").width();
    const y = (v) => s.priceToCoordinate(v), x0 = Math.max(0, ts.timeToCoordinate(p.barTime) ?? 0);
    const box = (a, b, cls) => { const ya = y(a), yb = y(b); if (ya == null || yb == null) return ""; return `<div class="zone ${cls}" style="left:${x0}px;width:${Math.max(0, W - x0)}px;top:${Math.min(ya, yb)}px;height:${Math.abs(ya - yb)}px"></div>`; };
    z.innerHTML = box(p.fill, p.target, "tp") + box(p.fill, p.stop, "sl");
    const u = upnl(p), r = u / p.risk;
    badge.hidden = false; badge.className = "pnl-badge " + G.cls(u);
    badge.innerHTML = `<small>${T("Canlı PnL", "Live PnL")}</small><b>${(u >= 0 ? "+" : "") + fmt.money(u)} USDC</b><span>${(r >= 0 ? "+" : "") + r.toFixed(2)}R · ${dur(Date.now() - p.openedAt)}</span>`;
  };
  const drawHist = () => {
    const n = history.length, wins = history.filter((h) => h.pnl > 0), net = history.reduce((s, h) => s + h.pnl, 0);
    const avg = n ? history.reduce((s, h) => s + (h.closedAt - h.openedAt), 0) / n : 0;
    $("#hist-sum").innerHTML = [
      ["📊", T("İşlem", "Trades"), n], ["✅", T("Kâr", "Wins"), wins.length], ["🛑", T("Zarar", "Losses"), n - wins.length],
      ["💰", T("Net", "Net"), `<span class="${G.cls(net)}">${(net >= 0 ? "+" : "") + fmt.money(net)}</span>`], ["⏱", T("Ort. süre", "Avg time"), n ? dur(avg) : "—"],
    ].map(([i, k, v]) => `<div><i aria-hidden="true">${i}</i><span>${k}</span><b>${v}</b></div>`).join("");
    $("#hist").innerHTML = n ? history.map((h) => `<tr><td><b>${esc(h.sym)}</b></td><td>${sideTag(h.side)}</td><td class="num">${fmt.price(h.fill)}</td><td class="num">${fmt.price(h.exit)}</td><td><span class="res ${h.why}">${h.why === "target" ? "🎯 TP" : h.why === "stop" ? "🛑 SL" : "✋ " + T("Elle", "Manual")}</span></td><td class="num ${G.cls(h.pnl)}">${(h.pnl >= 0 ? "+" : "") + fmt.money(h.pnl)}</td><td class="num ${G.cls(h.r)}">${(h.r >= 0 ? "+" : "") + h.r.toFixed(2)}R</td><td class="num">${dur(h.closedAt - h.openedAt)}</td></tr>`).join("")
      : `<tr><td colspan="8" class="empty">${T("Henüz kapanan işlem yok.", "No closed trades yet.")}</td></tr>`;
  };
  const drawRisk = () => {
    const used = openRisk(), cap = (bal * C.maxOpen) / 100;
    $("#rbox").innerHTML = `<h3>${T("Risk", "Risk")}</h3><div class="usage">
      <div class="bar-row"><header><span>${T("Açık risk", "Open risk")}</span><b class="mono">${fmt.money(used)} / ${fmt.money(cap)}</b></header><div class="bar ${used / cap > 0.8 ? "warn" : ""}"><span style="width:${Math.min(100, (used / cap) * 100)}%"></span></div></div>
      <div class="bar-row"><header><span>${T("Pozisyon", "Positions")}</span><b class="mono">${positions.length} / ${C.maxPos}</b></header><div class="bar"><span style="width:${(positions.length / C.maxPos) * 100}%"></span></div></div></div>
      <ul class="gate-icons" style="margin-top:12px"><li><i>💰</i>${fmt.pr(C.risk)} · ${fmt.money((bal * C.risk) / 100)} USDC</li><li><i>⚖️</i>${C.rrTxt}</li><li><i>⏱</i>${G.TF_LABEL[C.tf]} · ${T("her", "every")} ${C.scanSec}${T("sn", "s")}</li><li><i>🛑</i>${T("Stop zorunlu", "Stop required")}</li></ul>`;
  };
  document.addEventListener("glance:theme", () => { if (!$("#run").hidden) drawChart(); });
  document.addEventListener("glance:data", () => { if (!$("#run").hidden) drawWatch(); });
  addEventListener("resize", () => { if (!$("#run").hidden) drawZones(); });

  G.ready.then(() => { build(); drawProfiles(); });
})();
