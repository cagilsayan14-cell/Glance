/* GLANCE shared layer: language (EN/TR), live Hyperliquid data with sample fallback, header, theme, charts, plan picker. */
(function () {
  const G = (window.G = {});
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  G.store = store;
  G.esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- Language ----------
  const lang = (G.lang = store.get("glance-lang") === "tr" ? "tr" : "en");
  const T = (G.T = (tr, en) => (lang === "en" ? en : tr));
  G.B = (tr, en) => ({ tr, en }); // bilingual value, stored in the decision log
  G.tx = (v) => (v && typeof v === "object" && "en" in v ? v[lang] : v);
  const LOC = (G.locale = lang === "en" ? "en-US" : "tr-TR");
  document.documentElement.lang = lang;
  // Static HTML is written in English; elements carry their Turkish text in data-tr (and data-tr-ph for placeholders).
  if (lang === "tr") {
    document.querySelectorAll("[data-tr]").forEach((el) => (el.innerHTML = el.dataset.tr));
    document.querySelectorAll("[data-tr-ph]").forEach((el) => (el.placeholder = el.dataset.trPh));
    document.querySelectorAll("[data-tr-title]").forEach((el) => (el.title = el.dataset.trTitle));
  }

  // ---------- Formatting ----------
  const nf = (d) => new Intl.NumberFormat(LOC, { minimumFractionDigits: d, maximumFractionDigits: d });
  G.dec = (p) => (p >= 1000 ? 1 : p >= 10 ? 2 : p >= 1 ? 4 : p >= 0.01 ? 5 : 8);
  G.fmt = {
    price: (p) => nf(G.dec(p)).format(p),
    usd: (v, d = 2) => nf(d).format(v),
    pct: (v, d = 2) => (v > 0 ? "+" : "") + nf(d).format(v) + "%",
    pr: (v) => { const n = new Intl.NumberFormat(LOC, { maximumFractionDigits: 2 }).format(v); return lang === "en" ? n + "%" : "%" + n; },
    money: (v) => nf(Math.abs(v) < 100 ? 2 : 0).format(v), // small accounts need the decimals
    big: (v) => (v >= 1e9 ? nf(2).format(v / 1e9) + T(" mr", "B") : v >= 1e6 ? nf(0).format(v / 1e6) + T(" mn", "M") : nf(0).format(v)),
    rr: (v) => "1:" + nf(1).format(v),
    qty: (q) => nf(q < 1 ? 4 : q < 100 ? 2 : 0).format(q),
  };
  G.cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");

  // ---------- Market data: Hyperliquid (perps on the main DEX + HIP-3 DEXes), sample data as fallback ----------
  // Fields used by every page: s (key and label), coin (Hyperliquid id), cat, p (price), c (24h %), v (24h volume, USDC),
  // f (funding % per hour), oi (open interest, USDC), maxLev, dex, live.
  const CATS = (G.CATS = [
    { id: "crypto", tr: "Kripto", en: "Crypto", icon: "₿" },
    { id: "stock", tr: "Hisse", en: "Stocks", icon: "▲" },
    { id: "index", tr: "Endeks", en: "Indices", icon: "◆" },
    { id: "commodity", tr: "Emtia", en: "Commodities", icon: "◉" },
    { id: "fx", tr: "Döviz", en: "FX", icon: "¤" },
    { id: "other", tr: "Diğer", en: "Other", icon: "✦" },
  ]);
  G.catName = (id) => { const c = CATS.find((x) => x.id === id); return c ? T(c.tr, c.en) : id; };
  // Hyperliquid gives no asset class for HIP-3 markets, so known tickers are grouped by name.
  const SET = (s) => new Set(s.split(" "));
  const INDEX = SET("XYZ100 SPX SP500 US500 SPY NDX NAS100 US100 QQQ DJI US30 DOW RUT IWM DAX GER40 NIKKEI JP225 VIX HSI FTSE UK100 STOXX50 KOSPI");
  const COMMODITY = SET("GOLD XAU SILVER XAG COPPER HG PLATINUM XPT PALLADIUM XPD OIL WTI CL USOIL BRENT BRENTOIL UKOIL NATGAS NG GAS URANIUM COCOA COFFEE WHEAT CORN SUGAR SOYBEAN ALUMINUM NICKEL ZINC LITHIUM");
  const FX = SET("EUR EURUSD GBP GBPUSD JPY USDJPY CHF USDCHF AUD AUDUSD CAD USDCAD CNH USDCNH TRY USDTRY DXY MXN BRL INR KRW");
  const STOCK = SET("AAPL MSFT NVDA GOOGL GOOG AMZN META TSLA AVGO NFLX AMD INTC COIN HOOD MSTR PLTR ORCL CRM ADBE UBER BABA TSM ASML JPM V MA DIS NKE PYPL SHOP SQ CRCL SNOW ARM MU QCOM IBM BA GS WMT KO PEP MCD COST LLY UNH XOM CVX RIVN LCID GME AMC SPOT ABNB RBLX SMCI DELL SOFI NIO CSCO TXN SBUX MRNA PFE BAC C WFC T VZ CVNA AFRM RDDT DUOL APP NOW PANW CRWD NET DDOG ZS SNAP PINS ETSY EBAY TGT HD LOW F GM TM SONY BIDU JD PDD SE MELI CPNG LULU DKNG TTD SMR OKLO IONQ RGTI QUBT ACHR JOBY ASTS RKLB CRWV CIRCLE GEMI BMNR SBET");
  G.catOf = (symbol, dex) => {
    if (!dex) return "crypto";
    const s = symbol.toUpperCase();
    if (INDEX.has(s)) return "index";
    if (COMMODITY.has(s)) return "commodity";
    if (FX.has(s)) return "fx";
    if (STOCK.has(s)) return "stock";
    return "other";
  };
  // Largest coins by market cap, stablecoins excluded (approximate order; Hyperliquid has no market-cap data).
  const TOP_MCAP = "BTC ETH XRP BNB SOL TRX DOGE ADA HYPE LINK XLM BCH SUI AVAX LTC HBAR TON kSHIB DOT UNI XMR NEAR APT AAVE ICP ETC kPEPE ONDO TAO ENA".split(" ");
  const COMMODITY_ORDER = "GOLD SILVER WTI OIL CL BRENT BRENTOIL COPPER PLATINUM NATGAS PALLADIUM URANIUM".split(" ");

  const sample = (s, p, c, v, f, cat, maxLev) => ({ s, coin: s, dex: cat === "crypto" ? "" : "demo", cat, inst: s + "-PERP", p, prev: p / (1 + c / 100), c, v, f, oi: v * 0.4, maxLev, live: false });
  const SAMPLE = [
    sample("BTC", 97180, 1.21, 2.41e9, 0.0012, "crypto", 40), sample("ETH", 3418.6, 2.42, 1.37e9, 0.0018, "crypto", 25),
    sample("SOL", 182.4, 4.12, 6.12e8, -0.0004, "crypto", 20), sample("XRP", 2.1508, 0.37, 4.02e8, 0.0008, "crypto", 20),
    sample("BNB", 718.27, 1.86, 2.9e8, 0.0005, "crypto", 10), sample("DOGE", 0.38214, -2.21, 3.31e8, -0.0015, "crypto", 10),
    sample("HYPE", 27.41, 5.3, 3.9e8, 0.0021, "crypto", 10), sample("LINK", 15.1633, 4.55, 9.6e7, 0.0011, "crypto", 10),
    sample("AVAX", 24.1007, -1.64, 1.48e8, 0.0026, "crypto", 10), sample("SUI", 2.7794, -4.41, 1.33e8, 0.0022, "crypto", 10),
    sample("ADA", 0.9212, 0.84, 1.12e8, 0.0006, "crypto", 10), sample("LTC", 86.7638, -1.07, 6.1e7, 0.0009, "crypto", 10),
    sample("NVDA", 141.24, 0.52, 9.1e7, 0.000625, "stock", 10), sample("TSLA", 394.14, 0.57, 8.2e7, -0.0009, "stock", 20),
    sample("AAPL", 231.2, -0.3, 3.4e7, 0.000625, "stock", 10), sample("XYZ100", 27832, -0.02, 6.6e7, -0.0003, "index", 30),
    sample("GOLD", 3614.3, -1.2, 5.2e7, 0.0013, "commodity", 25), sample("SILVER", 41.2, -0.8, 1.9e7, 0.0011, "commodity", 20),
    sample("WTI", 68.4, 1.1, 1.1e7, 0.0007, "commodity", 20),
  ];
  G.COINS = SAMPLE.map((x) => ({ ...x }));
  let byCoin = new Map(G.COINS.map((c) => [c.coin, c]));
  G.coin = (s) => G.COINS.find((c) => c.s === s) || byCoin.get(s);
  G.dataMode = "sample";
  G.fmtFunding = (f) => (f > 0 ? "+" : "") + new Intl.NumberFormat(LOC, { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(f) + "%";

  const HL = "https://api.hyperliquid.xyz";
  G.hl = async (body, ms = 7000) => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(HL + "/info", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
      if (!r.ok) throw new Error("hyperliquid " + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  };
  const emit = (name) => document.dispatchEvent(new CustomEvent(name));
  let dexes = [""];
  const marketsOf = async (dex) => {
    const [meta, ctxs] = await G.hl({ type: "metaAndAssetCtxs", dex });
    const out = [];
    meta.universe.forEach((a, i) => {
      const x = ctxs[i]; if (!x || a.isDelisted) return;
      const coin = dex && !a.name.includes(":") ? `${dex}:${a.name}` : a.name, s = coin.includes(":") ? coin.split(":")[1] : coin;
      const p = +x.markPx, prev = +x.prevDayPx, v = +x.dayNtlVlm;
      if (!(p > 0) || !(v > 0)) return;
      out.push({ s, coin, dex, cat: G.catOf(s, dex), inst: s + "-PERP", p, prev, c: prev > 0 ? (p / prev - 1) * 100 : 0, v, f: +x.funding * 100, oi: +x.openInterest * p, maxLev: a.maxLeverage, szDec: a.szDecimals, live: true });
    });
    return out;
  };
  // One market per label: the main DEX wins for crypto names, otherwise the most traded venue.
  const merge = (lists) => {
    const best = new Map();
    lists.flat().forEach((m) => { const o = best.get(m.s); if (!o || (o.dex && !m.dex) || (!!o.dex === !!m.dex && m.v > o.v)) best.set(m.s, m); });
    return [...best.values()].sort((a, b) => b.v - a.v);
  };
  let lists = {};
  const apply = () => { G.COINS = merge(Object.values(lists)); byCoin = new Map(G.COINS.map((c) => [c.coin, c])); G.updatedAt = new Date(); };
  const loadDex = async (dex) => { lists[dex] = await marketsOf(dex); };
  const loadAll = async () => {
    try { const d = await G.hl({ type: "perpDexs" }); dexes = d.map((x) => (x ? x.name : "")); } catch { dexes = [""]; }
    await loadDex(""); // the main DEX must work, HIP-3 DEXes are best effort
    await Promise.allSettled(dexes.filter(Boolean).map(loadDex));
    G.dataMode = "live"; apply();
  };

  // Live prices: WebSocket allMids for every DEX, REST polling if the socket is unavailable.
  const setMid = (coin, px) => { const m = byCoin.get(coin); if (!m || !(px > 0)) return; m.p = px; if (m.prev > 0) m.c = (px / m.prev - 1) * 100; };
  const onMids = (mids, dex) => { for (const k in mids) setMid(dex && !k.includes(":") ? `${dex}:${k}` : k, +mids[k]); };
  let lastWs = 0, pollTimer = null;
  const poll = async () => { try { onMids(await G.hl({ type: "allMids" }, 4000), ""); } catch {} };
  const startPolling = () => { if (!pollTimer) pollTimer = setInterval(() => { if (Date.now() - lastWs > 6000) poll(); }, 3000); };
  const openSocket = () => {
    let ws; try { ws = new WebSocket("wss://api.hyperliquid.xyz/ws"); } catch { return startPolling(); }
    ws.onopen = () => dexes.forEach((dex) => ws.send(JSON.stringify({ method: "subscribe", subscription: dex ? { type: "allMids", dex } : { type: "allMids" } })));
    ws.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.channel === "allMids" && m.data && m.data.mids) { lastWs = Date.now(); onMids(m.data.mids, m.data.dex || ""); } } catch {} };
    ws.onclose = () => setTimeout(openSocket, 5000);
    startPolling();
  };

  G.ready = (async () => {
    try { await loadAll(); } catch { G.dataMode = "sample"; }
    if (G.dataMode === "live") {
      openSocket();
      setInterval(() => loadDex("").then(apply).catch(() => {}), 15000); // funding, OI, volume, 24h reference price
      setInterval(() => Promise.allSettled(dexes.filter(Boolean).map(loadDex)).then(apply), 30000);
      setInterval(() => emit("glance:tick"), 1000); // repaint prices once a second at most
      setInterval(() => emit("glance:data"), 15000);
    }
    paintTicker(); paintDataBadge();
  })();

  // ---------- Candles ----------
  const seeded = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const TF = { "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
  const tzShift = -new Date().getTimezoneOffset() * 60; // chart shows local time
  G.TF_LABEL = { "15m": T("15dk", "15m"), "1h": T("1s", "1h"), "4h": T("4s", "4h"), "1d": T("1g", "1D") };
  G.sampleCandles = (sym, tf = "4h", n = 160, drift = 0.0012) => {
    let h = 7; for (const ch of sym + tf) h = (h * 31 + ch.charCodeAt(0)) % 2147483647;
    const r = seeded(h || 1), step = TF[tf], now = Math.floor(Date.now() / 1000 / step) * step;
    const vol = tf === "1d" ? 0.03 : tf === "4h" ? 0.016 : tf === "1h" ? 0.009 : 0.005;
    let p = 100; const raw = [];
    for (let i = 0; i < n; i++) {
      const o = p, c = o * (1 + (r() - 0.5 + drift * 40) * vol * 2);
      raw.push({ o, c, h: Math.max(o, c) * (1 + r() * vol * 0.6), l: Math.min(o, c) * (1 - r() * vol * 0.6), v: 40 + r() * 100 });
      p = c;
    }
    const k = (G.coin(sym) || { p: 100 }).p / raw.at(-1).c;
    const out = raw.map((x, i) => ({ time: now - (n - 1 - i) * step + tzShift, open: x.o * k, high: x.h * k, low: x.l * k, close: x.c * k, value: x.v }));
    out.sample = true; // lets the assistant say when its numbers come from sample candles
    return out;
  };
  const cache = {};
  G.getCandles = async (sym, tf, maxAge = 60000) => {
    const key = sym + tf, m = G.coin(sym);
    if (cache[key] && Date.now() - cache[key].at < maxAge) return cache[key].data;
    if (G.dataMode === "live" && m && m.live) {
      try {
        const now = Date.now(), d = await G.hl({ type: "candleSnapshot", req: { coin: m.coin, interval: tf, startTime: now - 200 * TF[tf] * 1000, endTime: now } });
        const data = d.map((k) => ({ time: Math.floor(k.t / 1000) + tzShift, open: +k.o, high: +k.h, low: +k.l, close: +k.c, value: +k.v * +k.c }));
        if (data.length > 10) { cache[key] = { at: now, data }; return data; }
      } catch {}
    }
    return G.sampleCandles(sym, tf);
  };
  G.candles = (sym, tf) => (cache[sym + tf] ? cache[sym + tf].data : G.sampleCandles(sym, tf));

  // ---------- Chart (TradingView Lightweight Charts) ----------
  const css = (v) => getComputedStyle(document.body).getPropertyValue(v).trim();
  G.chart = (box, sym, tf, levels = []) => {
    box.innerHTML = "";
    const LC = window.LightweightCharts;
    const dec = G.dec((G.coin(sym) || { p: 1 }).p);
    const chart = LC.createChart(box, {
      autoSize: true,
      layout: { background: { type: "solid", color: "transparent" }, textColor: css("--muted"), fontFamily: "system-ui, sans-serif" },
      grid: { vertLines: { color: css("--chart-grid") }, horzLines: { color: css("--chart-grid") } },
      rightPriceScale: { borderColor: "rgba(120,130,160,.4)" },
      timeScale: { borderColor: "rgba(120,130,160,.4)", timeVisible: tf !== "1d" },
      localization: { locale: LOC },
      crosshair: { mode: 0 },
    });
    const UP = css("--up"), DN = css("--down");
    const main = chart.addSeries(LC.CandlestickSeries, { upColor: UP, downColor: DN, borderVisible: false, wickUpColor: UP, wickDownColor: DN, priceFormat: { type: "price", precision: dec, minMove: 1 / 10 ** dec } });
    const vol = chart.addSeries(LC.HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false, color: "rgba(120,130,160,.35)" });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const COL = { entry: css("--gold"), stop: DN, target: UP };
    const NAME = { entry: T("giriş", "entry"), stop: "stop", target: T("hedef", "target") };
    levels.forEach(([price, k]) => main.createPriceLine({ price, color: COL[k] || "#8796ae", lineWidth: k === "entry" ? 2 : 1, lineStyle: k === "entry" ? 0 : 2, title: NAME[k] || k }));
    const ref = { chart, series: main, removed: false };
    ref.loaded = G.getCandles(sym, tf).then((data) => {
      if (ref.removed) return data;
      main.setData(data); vol.setData(data.map((d) => ({ time: d.time, value: d.value, color: (d.close >= d.open ? UP : DN) + "55" })));
      chart.timeScale().fitContent();
      // The last candle follows the live price between candle refreshes.
      const last = { ...data.at(-1) };
      ref.onTick = () => { const m = G.coin(sym); if (ref.removed || !m || !m.live || data.sample) return; last.close = m.p; last.high = Math.max(last.high, m.p); last.low = Math.min(last.low, m.p); main.update(last); };
      document.addEventListener("glance:tick", ref.onTick);
      return data;
    });
    ref.remove = () => { ref.removed = true; if (ref.onTick) document.removeEventListener("glance:tick", ref.onTick); chart.remove(); };
    return ref;
  };

  // Liquidation heatmap (modelled around the live price; the real product would use a paid feed such as Coinglass).
  G.heatmap = (box, sym) => {
    const W = box.clientWidth || 320, H = box.clientHeight || 220, cols = 48, rows = 30, m = { l: 0, r: 84, t: 4, b: 4 };
    const c = G.coin(sym), lo = c.p * 0.9, hi = c.p * 1.1, cw = (W - m.l - m.r) / cols, rh = (H - m.t - m.b) / rows;
    const clusters = [[c.p * 1.042, 1], [c.p * 0.955, 0.95], [c.p * 1.078, 0.55], [c.p * 0.921, 0.6]];
    const r = seeded(c.s.charCodeAt(0) * 97);
    let g = "";
    for (let y = 0; y < rows; y++) {
      const pr = hi - ((y + 0.5) / rows) * (hi - lo);
      for (let x = 0; x < cols; x++) {
        let v = 0; for (const [cp, w] of clusters) v += w * Math.exp(-(((pr - cp) / (c.p * 0.007)) ** 2)) * (0.3 + 0.7 * (x / cols));
        v = Math.min(1, v + r() * 0.16);
        const col = v > 0.7 ? "#fde047" : v > 0.45 ? "#f59e0b" : v > 0.22 ? "#7c3aed" : "#1e1b4b";
        g += `<rect x="${(m.l + x * cw).toFixed(1)}" y="${(m.t + y * rh).toFixed(1)}" width="${(cw + 0.6).toFixed(1)}" height="${(rh + 0.6).toFixed(1)}" fill="${col}" opacity="${(0.35 + v * 0.65).toFixed(2)}"/>`;
      }
    }
    const yp = (v) => m.t + ((hi - v) / (hi - lo)) * (H - m.t - m.b);
    const lab = (v, t, col) => `<text x="${W - m.r + 6}" y="${yp(v) + 4}" fill="${col}" font-size="11" font-family="ui-monospace,monospace">${t}</text>`;
    g += `<line x1="0" x2="${W - m.r}" y1="${yp(c.p)}" y2="${yp(c.p)}" stroke="#fff" stroke-width="1.5" stroke-dasharray="4 3"/>` + lab(c.p, G.fmt.price(c.p), "currentColor") + lab(clusters[0][0], G.fmt.price(clusters[0][0]), "#f59e0b") + lab(clusters[1][0], G.fmt.price(clusters[1][0]), "#f59e0b");
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" role="img" aria-label="${sym} ${T("likidasyon ısı haritası", "liquidation heatmap")}">${g}</svg>`;
    return { shortCluster: clusters[0][0], longCluster: clusters[1][0] };
  };
  G.heatNote = () => T("Tahminidir; güncel fiyat etrafında modellenmiştir", "Estimated · modelled around the live price");

  // Open interest share bar (Hyperliquid has no long/short account ratio).
  G.oiBar = (c, max) => `<span class="lsrow"><span class="lsb oi"><i style="width:${Math.max(2, Math.round((c.oi / max) * 100))}%"></i></span><span class="mono">${G.fmt.big(c.oi)}</span></span>`;

  // ---------- Header, mode switch, theme, language, ticker ----------
  const ICON = {
    sun: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    menu: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  };
  const page = document.body.dataset.page || "";
  const pageMode = { algo: "pro", asistan: "basic", home: "basic" }[page];
  const mode = pageMode || (store.get("glance-mode") === "algo" ? "pro" : "basic");
  document.body.dataset.mode = mode;
  if (pageMode && page !== "home") store.set("glance-mode", page);
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
  const t0 = store.get("glance-theme");
  document.body.dataset.theme = t0 === "light" || t0 === "dark" ? t0 : mq && mq.matches ? "light" : "dark";

  const LINKS = [["asistan.html", T("Asistan", "Assistant"), "asistan"], ["algo.html", T("Algo trade", "Algo trading"), "algo"], ["piyasa.html", T("Piyasalar", "Markets"), "piyasa"], ["kayit.html", T("Karar kaydı", "Decision log"), "kayit"]];
  const links = LINKS.map(([h, t, p]) => `<li><a href="${h}"${p === page ? ' aria-current="page"' : ""}>${t}</a></li>`).join("");
  const isAlgo = mode === "pro";
  const header = document.createElement("header");
  header.className = "site-header";
  header.innerHTML = `
    <a class="skip-link" href="#main">${T("İçeriğe geç", "Skip to content")}</a>
    <nav class="nav" aria-label="${T("Ana gezinme", "Main navigation")}">
      <a class="brand" href="index.html"><img src="img/logo.svg" alt="" width="34" height="34"><span>GLANCE</span></a>
      <ul class="nav-links">${links}</ul>
      <div class="nav-right">
        <div class="segment mode-switch" role="group" aria-label="${T("Çalışma modu", "Mode")}"><button type="button" data-go="asistan.html" aria-pressed="${!isAlgo}">${T("Asistan", "Assistant")}</button><button type="button" data-go="algo.html" aria-pressed="${isAlgo}">Algo</button></div>
        <span class="badge badge-muted data-badge" id="data-badge">…</span>
        <button type="button" class="theme-btn lang-btn" id="lang-btn" aria-label="${T("Switch to English", "Türkçeye geç")}">${lang === "en" ? "TR" : "EN"}</button>
        <button type="button" class="theme-btn" id="theme-btn"></button>
        <button class="menu-btn" type="button" aria-expanded="false" aria-controls="mobile-menu" aria-label="${T("Menüyü aç", "Open menu")}">${ICON.menu}</button>
      </div>
    </nav>
    <div class="mobile-menu" id="mobile-menu"><ul>${links}</ul></div>
    <div class="ticker-strip" aria-label="${T("Canlı fiyatlar", "Live prices")}"><div class="ticker-track" id="ticker-track"></div></div>`;
  document.body.prepend(header);
  // Ticker: top crypto by market cap (busiest 20 of the top 30), the 10 busiest stocks, then the main commodities.
  G.tickerList = () => {
    const live = G.COINS, find = (s) => live.find((c) => c.s === s);
    const crypto = TOP_MCAP.map(find).filter(Boolean).slice(0, 30);
    const busy = new Set([...crypto].sort((a, b) => b.v - a.v).slice(0, 20));
    const stocks = live.filter((c) => c.cat === "stock").sort((a, b) => b.v - a.v).slice(0, 10);
    const comm = COMMODITY_ORDER.map((s) => live.find((c) => c.s === s && c.cat === "commodity")).filter(Boolean);
    const idx = live.filter((c) => c.cat === "index").sort((a, b) => b.v - a.v).slice(0, 2);
    return [...crypto.filter((c) => busy.has(c)), ...stocks, ...idx, ...comm];
  };
  let tickerKeys = "";
  const tickItem = (c) => `<span class="tk" data-s="${c.s}"><i class="tk-cat tk-${c.cat}"></i>${c.s}<b>${G.fmt.price(c.p)}</b><em class="${G.cls(c.c)}">${G.fmt.pct(c.c)}</em></span>`;
  function paintTicker() {
    const list = G.tickerList(), keys = list.map((c) => c.s).join();
    const track = header.querySelector("#ticker-track");
    if (keys !== tickerKeys) { tickerKeys = keys; const html = list.map(tickItem).join(""); track.innerHTML = html + html; return; }
    // Same markets: update numbers in place so the scrolling never jumps.
    list.forEach((c) => track.querySelectorAll(`[data-s="${c.s}"]`).forEach((el) => {
      const b = el.querySelector("b"), em = el.querySelector("em"), txt = G.fmt.price(c.p);
      if (b.textContent !== txt) { el.classList.remove("flash-up", "flash-down"); void el.offsetWidth; el.classList.add(c.p >= (el._p || c.p) ? "flash-up" : "flash-down"); b.textContent = txt; }
      el._p = c.p; em.textContent = G.fmt.pct(c.c); em.className = G.cls(c.c);
    }));
  }
  document.addEventListener("glance:tick", paintTicker);
  function paintDataBadge() {
    const b = header.querySelector("#data-badge"), f = document.querySelector("#foot-data");
    if (G.dataMode === "live") {
      b.className = "badge badge-ok data-badge"; b.innerHTML = `<span class="dot pulse"></span>${T("Canlı · Hyperliquid", "Live · Hyperliquid")}`;
      b.title = T("Fiyat, mum, funding ve open interest verileri Hyperliquid'den canlı alınır. Isı haritası tahminidir.", "Prices, candles, funding and open interest stream live from Hyperliquid. The heatmap is an estimate.");
    } else {
      b.className = "badge badge-warn data-badge"; b.textContent = T("Örnek veri", "Sample data");
      b.title = T("Hyperliquid'e ulaşılamadı, örnek veri gösteriliyor.", "Hyperliquid could not be reached, showing sample data.");
    }
    if (f) f.textContent = G.dataMode === "live" ? T("Piyasa verisi: Hyperliquid (canlı)", "Market data: Hyperliquid (live)") : T("Piyasa verisi: örnek veri", "Market data: sample data");
  }

  const reduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  header.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => {
    if (b.getAttribute("aria-pressed") === "true") return;
    const ov = document.createElement("div");
    ov.className = `mode-overlay${reduced() ? " still" : ""}`;
    ov.setAttribute("role", "status");
    ov.innerHTML = `${reduced() ? "" : '<img src="img/logo.svg" alt="" width="72" height="72">'}<p>${b.dataset.go === "algo.html" ? T("Algo moduna geçiliyor…", "Switching to algo trading…") : T("Asistan moduna geçiliyor…", "Switching to assistant…")}</p>`;
    document.body.append(ov);
    setTimeout(() => (location.href = b.dataset.go), 420);
  }));
  const themeBtn = header.querySelector("#theme-btn");
  const paint = () => { const light = document.body.dataset.theme === "light"; themeBtn.innerHTML = light ? ICON.moon : ICON.sun; themeBtn.setAttribute("aria-label", light ? T("Gece moduna geç", "Dark mode") : T("Gündüz moduna geç", "Light mode")); };
  paint();
  themeBtn.addEventListener("click", () => { const next = document.body.dataset.theme === "light" ? "dark" : "light"; store.set("glance-theme", next); document.body.dataset.theme = next; paint(); document.dispatchEvent(new CustomEvent("glance:theme")); });
  header.querySelector("#lang-btn").addEventListener("click", () => { store.set("glance-lang", lang === "en" ? "tr" : "en"); location.reload(); });
  const menuBtn = header.querySelector(".menu-btn");
  menuBtn.addEventListener("click", () => { const m = header.querySelector("#mobile-menu"); const open = !m.classList.contains("open"); m.classList.toggle("open", open); menuBtn.setAttribute("aria-expanded", String(open)); });

  const footer = document.createElement("footer");
  footer.className = "site-footer";
  footer.innerHTML = `<div class="row"><span class="badge badge-dry">${T("Sanal hesap", "Paper account")}</span><span id="foot-data"></span><span>· ${T("Demo amaçlıdır, yatırım tavsiyesi değildir.", "Demo · not investment advice.")}</span></div>`;
  document.body.append(footer);

  G.toast = (msg, kind = "") => {
    let wrap = document.querySelector(".toast-wrap");
    if (!wrap) { wrap = document.createElement("div"); wrap.className = "toast-wrap"; wrap.setAttribute("aria-live", "polite"); document.body.append(wrap); }
    const t = document.createElement("div"); t.className = "toast " + kind; t.innerHTML = msg; wrap.append(t);
    setTimeout(() => t.remove(), 4200);
  };


  // ---------- Market cards and category tiles (markets page and home) ----------
  // Coin logos: CC0 icon set in img/coins (crypto and fiat only). Everything else gets a coloured monogram.
  const ICONS = new Set("0xbtc 1inch 2give aave abt act actn ada add adx ae aeon aeur agi agrs aion algo amb amp ampl ankr ant ape apex appc ardr arg ark arn arnx ary ast atlas atm atom audr aury auto avax aywa bab bal band bat bay bcbc bcc bcd bch bcio bcn bco bcpt bdl beam bela bix blcn blk block blz bnb bnt bnty booty bos bpt bq brd bsd bsv btc btcd btch btcp btcz btdx btg btm bts btt btx burst bze call cc cdn cdt cenz chain chat chips chsb chz cix clam cloak cmm cmt cnd cnx cny cob colx comp coqui cred crpt crv crw cs ctr ctxc cvc d dai dash dat data dbc dcn dcr deez dent dew dgb dgd dlt dnt dock doge dot drgn drop dta dth dtr ebst eca edg edo edoge ela elec elf elix ella emb emc emc2 eng enj entrp eon eop eos eqli equa etc eth ethos etn etp eur evx exmo exp fair fct fida fil fjc fldc flo flux fsn ftc fuel fun game gas gbp gbx gbyte generic gin glxt gmr gmt gno gnt gold grc grin grs grt gsc gto gup gusd gvt gxs gzr hight hns hodl hot hpb hsr ht html huc husd hush icn icp icx ignis ilk ink ins ion iop iost iotx iq itc jnt jpy kcs kin klown kmd knc krb ksm lbc lend leo link lkk loom lpt lrc lsk ltc lun maid mana matic max mcap mco mda mds med meetone mft miota mith mkr mln mnx mnz moac mod mona msr mth mtl music mzc nano nas nav ncash ndz nebl neo neos neu nexo ngc nio nkn nlc2 nlg nmc nmr npxs ntbc nuls nxs nxt oax ok omg omni one ong ont oot ost ox oxt oxy part pasc pasl pax paxg pay payx pink pirl pivx plr poa poe polis poly pot powr ppc ppp ppt pre prl pungo pura qash qiwi qlc qnt qrl qsp qtum r rads rap ray rcn rdd rdn ren rep repv2 req rhoc ric rise rlc rpx rub rvn ryo safe safemoon sai salt san sand sbd sberbank sc ser shift sib sin skl sky slr sls smart sngls snm snt snx soc sol spacehbit spank sphtx srn stak start steem storj storm stox stq strat stx sub sumo sushi sys taas tau tbx tel ten tern tgch theta tix tkn tks tnb tnc tnt tomo tpay trig trtl trx tusd tzc ubq uma uni unity usd usdc usdt utk veri vet via vib vibe vivo vrc vrsc vtc vtho wabi wan waves wax wbtc wgr wicc wings wpr wtc x xas xbc xbp xby xcp xdn xem xin xlm xmcc xmg xmo xmr xmy xp xpa xpm xpr xrp xsg xtz xuc xvc xvg xzc yfi yoyow zcl zec zel zen zest zil zilla zrx".split(" "));
  const base = (s) => s.replace(/^k(?=[A-Z])/, "").toLowerCase();
  G.logo = (c) => {
    const k = base(c.s);
    if ((c.cat === "crypto" || c.cat === "fx") && ICONS.has(k)) return `<span class="logo ic-${c.cat}"><img src="img/coins/${k}.svg" alt="" loading="lazy"></span>`;
    return `<span class="logo mono-logo ic-${c.cat}">${G.esc(base(c.s).toUpperCase().slice(0, 2))}</span>`;
  };
  const chg = (c, big) => `<span class="chg ${big ? "big " : ""}${G.cls(c.c)}">${c.c >= 0 ? "▲" : "▼"} ${G.fmt.pct(Math.abs(c.c)).replace("+", "")}</span>`;
  G.chg = chg;
  G.marketCard = (c, selected) => `<button type="button" class="mk ic-${c.cat}${Math.abs(c.c) >= 5 ? " hot" : ""}" data-s="${G.esc(c.s)}" aria-pressed="${!!selected}" title="${G.esc(c.s)} · ${G.catName(c.cat)}">
      <span class="mk-top">${G.logo(c)}<span class="mk-lev">${c.maxLev || "—"}x</span></span>
      <span class="mk-sym">${G.esc(c.s)}</span>
      <span class="mk-px">${G.fmt.price(c.p)}</span>
      ${chg(c, true)}
      <span class="spark" data-s="${G.esc(c.s)}"></span>
      <span class="mk-shine" aria-hidden="true"></span></button>`;
  G.rowItem = (c) => `<a class="row-item" href="piyasa.html#${c.cat}" data-s="${G.esc(c.s)}">${G.logo(c)}<b>${G.esc(c.s)}</b><span class="mk-px">${G.fmt.price(c.p)}</span>${chg(c)}</a>`;
  // Repaint prices inside already-drawn cards and rows without rebuilding them.
  G.refreshCards = (root) => root.querySelectorAll("[data-s]").forEach((el) => {
    const c = G.coin(el.dataset.s), px = el.querySelector(".mk-px"); if (!c || !px) return;
    const txt = G.fmt.price(c.p);
    if (px.textContent !== txt) { px.classList.remove("flash-up", "flash-down"); void px.offsetWidth; px.classList.add(c.p >= (el._p || c.p) ? "flash-up" : "flash-down"); px.textContent = txt; }
    el._p = c.p;
    const ch = el.querySelector(".chg"); if (ch) ch.outerHTML = chg(c, ch.classList.contains("big"));
  });
  // 24h sparklines from 1h candles, fetched once per market and cached.
  const sparkCache = {};
  const sparkSvg = (data) => {
    const v = data.map((d) => d.close), lo = Math.min(...v), hi = Math.max(...v), W = 120, H = 34, k = hi > lo ? H / (hi - lo) : 0;
    const pts = v.map((x, i) => `${((i / (v.length - 1)) * W).toFixed(1)},${(H - (x - lo) * k).toFixed(1)}`).join(" ");
    const up = v.at(-1) >= v[0], col = up ? "var(--safe)" : "var(--risky)", id = "g" + Math.random().toString(36).slice(2, 8);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs><polygon points="0,${H} ${pts} ${W},${H}" fill="url(#${id})"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
  };
  G.fillSparks = async (root, max = 16) => {
    const els = [...root.querySelectorAll(".spark[data-s]:empty")].slice(0, max);
    for (const el of els) {
      const s = el.dataset.s;
      try {
        if (!sparkCache[s]) sparkCache[s] = G.getCandles(s, "1h").then((d) => d.slice(-24));
        const d = await sparkCache[s];
        if (d.length > 2) el.innerHTML = sparkSvg(d);
      } catch {}
    }
  };
  // Cards tilt towards the pointer.
  document.addEventListener("pointermove", (e) => {
    const el = e.target.closest && e.target.closest(".mk, .spot"); if (!el) return;
    const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty("--ry", (x * 10).toFixed(2) + "deg"); el.style.setProperty("--rx", (-y * 10).toFixed(2) + "deg");
  });
  document.addEventListener("pointerout", (e) => { const el = e.target.closest && e.target.closest(".mk, .spot"); if (el && !el.contains(e.relatedTarget)) { el.style.removeProperty("--rx"); el.style.removeProperty("--ry"); } });
  G.catTiles = (sel) => {
    const all = G.COINS, mover = (list) => [...list].sort((a, b) => Math.abs(b.c) - Math.abs(a.c))[0];
    const tile = (id, name, glyph, list) => { const m = mover(list); return `<button type="button" class="cat-tile ct-${id}" data-cat="${id}" aria-pressed="${sel === id}"><span class="glyph">${glyph}</span><span><b>${name}</b><small>${list.length} ${T("piyasa", list.length === 1 ? "market" : "markets")}</small></span>${m ? `<span class="mover">${G.esc(m.s)} ${G.fmt.pct(m.c, 1)}</span>` : ""}</button>`; };
    return tile("all", T("Tümü", "All"), "∑", all) + G.CATS.map((k) => { const list = all.filter((c) => c.cat === k.id); return list.length ? tile(k.id, G.catName(k.id), k.icon, list) : ""; }).join("");
  };

  // ---------- Plan picker (pairs, horizon and the user's own risk settings; needs risk.js) ----------
  G.HZ_TF = { scalp: "15m", swing: "1h", pozisyon: "4h" };
  G.HZ_NAME = { scalp: T("Kısa vade", "Short-term"), swing: "Swing", pozisyon: T("Uzun vade", "Long-term") };
  G.planPicker = (box, opts = {}) => {
    const st = Object.assign({ pairs: ["BTC", "ETH"], horizon: "swing" }, opts.value || {}, G.riskFor("user"));
    let pcat = "crypto";
    const HZ = [["scalp", T("15dk – 1s · saatler", "15m – 1h · hours")], ["swing", T("1s – 4s · günler", "1h – 4h · days")], ["pozisyon", T("4s – 1g · haftalar", "4h – 1D · weeks")]];
    const draw = () => {
      box.innerHTML = `
      <div class="pick-group"><div class="pick-h">${T("Pariteler", "Pairs")} <span class="faint">${st.pairs.length} ${T("seçili", "selected")}</span></div>
        <div class="cat-tabs mini">${G.CATS.filter((k) => G.COINS.some((c) => c.cat === k.id)).map((k) => `<button type="button" data-pcat="${k.id}" aria-pressed="${pcat === k.id}"><span>${k.icon}</span>${G.catName(k.id)}</button>`).join("")}</div>
        <div class="pick-pairs">${G.COINS.filter((c) => c.cat === pcat).slice(0, opts.pairLimit || 12).map((c) => `<button type="button" class="chip pick" data-pair="${c.s}" aria-pressed="${st.pairs.includes(c.s)}">${c.s}<em class="${G.cls(c.c)}">${G.fmt.pct(c.c, 1)}</em></button>`).join("")}</div></div>
      <div class="pick-group"><div class="pick-h">${T("İşlem vadesi", "Horizon")}</div>
        <div class="pick-cards">${HZ.map(([k, d]) => `<button type="button" class="pick-card" data-hz="${k}" aria-pressed="${st.horizon === k}"><b>${G.HZ_NAME[k]}</b><span>${d}</span></button>`).join("")}</div></div>
      <div class="pick-group"><div class="pick-h">${T("Risk ayarların", "Your risk settings")}</div><div data-risk-box></div></div>`;
      G.riskEditor(box.querySelector("[data-risk-box]"), "user", (k, v) => { st[k] = v; opts.onChange && opts.onChange(st); });
      box.querySelectorAll("[data-pair]").forEach((b) => (b.onclick = () => { const s = b.dataset.pair; st.pairs = st.pairs.includes(s) ? st.pairs.filter((x) => x !== s) : st.pairs.concat(s); if (!st.pairs.length) st.pairs = [s]; draw(); }));
      box.querySelectorAll("[data-hz]").forEach((b) => (b.onclick = () => { st.horizon = b.dataset.hz; draw(); }));
      box.querySelectorAll("[data-pcat]").forEach((b) => (b.onclick = () => { pcat = b.dataset.pcat; draw(); }));
      opts.onChange && opts.onChange(st);
    };
    draw();
    st.redraw = draw;
    return st;
  };
})();
