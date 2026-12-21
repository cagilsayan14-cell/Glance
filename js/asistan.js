(function () {
  const { fmt, esc, T, B } = G;
  const $ = (s) => document.querySelector(s);
  let sym = "ETH", tf = "1h", prop = null, reasons = [], orders = [], ready = false, plan, chartRef = null, rt = "oi";
  const side$ = (s) => (s === "long" ? "Long" : "Short");

  // ---- Chart ----
  const drawTf = () => { $("#tf").innerHTML = ["15m", "1h", "4h", "1d"].map((t) => `<button type="button" class="chip" data-tf="${t}" aria-pressed="${t === tf}">${G.TF_LABEL[t]}</button>`).join(""); $("#tf").querySelectorAll("[data-tf]").forEach((b) => (b.onclick = () => { tf = b.dataset.tf; drawTf(); drawChart(); })); };
  const drawHead = () => { const c = G.coin(sym); $("#c-sym").textContent = c.inst; $("#c-px").innerHTML = `${fmt.price(c.p)} <span class="${G.cls(c.c)}">${fmt.pct(c.c)}</span>`; };
  const drawChart = () => {
    drawHead();
    const lv = prop && prop.sym === sym ? [[prop.entry, "entry"], [prop.stop, "stop"], [prop.target, "target"]] : [];
    if (chartRef) chartRef.remove();
    chartRef = G.chart($("#chart"), sym, tf, lv);
  };
  document.addEventListener("glance:theme", drawChart);

  // ---- Right panel ----
  const drawRight = () => {
    const c = G.coin(sym), box = $("#rbox");
    if (rt === "oi") {
      const top = [...G.COINS].sort((a, b) => b.oi - a.oi).slice(0, 8), max = top[0] ? top[0].oi : 1;
      box.innerHTML = `<div class="mini-stats"><div><span>${c.s} open interest</span><b>${fmt.big(c.oi)} USDC</b></div><div><span>${T("Kaldıraç sınırı", "Max leverage")}</span><b>${c.maxLev || "—"}x</b></div></div>
      <div class="table-wrap" style="margin-top:12px"><table class="dense"><thead><tr><th>${T("Piyasa", "Market")}</th><th>Open interest</th></tr></thead><tbody>${top.map((x) => `<tr><td><b>${x.s}</b></td><td>${G.oiBar(x, max)}</td></tr>`).join("")}</tbody></table></div>`;
    } else if (rt === "liq") {
      box.innerHTML = `<div class="heat" id="heat"></div><div class="heat-legend">${T("az", "low")}<i></i>${T("çok", "high")}</div><p class="faint" style="font-size:.8rem;margin:8px 0 0">${T("Parlak bantlar, likidasyonların yoğunlaştığı seviyeleri gösterir. Fiyat çoğu zaman bu bölgelere yönelir.", "Bright bands are clustered liquidation levels; price tends to be pulled toward them.")} ${G.heatNote()}.</p>`;
      G.heatmap($("#heat"), sym);
    } else {
      box.innerHTML = `<div class="mini-stats"><div><span>Funding (1h)</span><b class="${G.cls(-c.f)}">${G.fmtFunding(c.f)}</b></div><div><span>${T("24s hacim", "24h volume")}</span><b>${fmt.big(c.v)} USDC</b></div></div>
      <div class="table-wrap" style="margin-top:12px"><table class="dense"><thead><tr><th>${T("Parite", "Pair")}</th><th class="num">Funding</th></tr></thead><tbody>${G.COINS.slice(0, 8).map((x) => `<tr><td><b>${x.s}</b></td><td class="num ${G.cls(-x.f)}">${G.fmtFunding(x.f)}</td></tr>`).join("")}</tbody></table></div>`;
    }
  };
  $("#rtabs").querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => { rt = b.dataset.t; $("#rtabs").querySelectorAll("[data-t]").forEach((x) => x.setAttribute("aria-selected", x === b)); drawRight(); }));
  document.addEventListener("glance:data", () => { drawHead(); if (rt !== "liq") drawRight(); });

  // ---- Chat ----
  const convo = $("#convo");
  const say = (html, who = "ai") => { const d = document.createElement("div"); d.className = "bubble " + (who === "ai" ? "mentor" : "user"); d.innerHTML = (who === "ai" ? "<small>GLANCE</small>" : "") + html; convo.append(d); convo.scrollTop = convo.scrollHeight; return d; };
  const idle = () => ($("#agent-state").textContent = T("hazır", "ready"));
  const think = (ms, fn) => { $("#agent-state").textContent = T("veriler inceleniyor…", "reading data…"); const d = say('<span class="typing"><i></i><i></i><i></i></span>'); setTimeout(async () => { await fn(d); idle(); }, ms); };
  const quick = () => {
    const opts = plan.pairs.slice(0, 3).map((s) => [T(`${s} için plan hazırla`, `Plan a ${s} trade`), () => propose(s)]).concat([[T("Piyasa özeti", "Market summary"), summary], [T("Neden bu stop?", "Why this stop?"), whyStop]]);
    $("#quick").innerHTML = opts.map(([t], i) => `<button type="button" class="chip" data-q="${i}">${t}</button>`).join("");
    $("#quick").querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => { say(esc(opts[b.dataset.q][0]), "user"); opts[b.dataset.q][1](); }));
  };

  const summary = () => think(900, (d) => {
    d.remove();
    const oi = [...G.COINS].sort((a, b) => b.oi - a.oi).slice(0, 2), hot = [...G.COINS].sort((a, b) => b.f - a.f)[0], neg = G.COINS.filter((c) => c.f < 0).slice(0, 3);
    const best = [...G.COINS].sort((a, b) => b.c - a.c)[0], cats = G.CATS.filter((k) => G.COINS.some((c) => c.cat === k.id)).map((k) => G.catName(k.id)).join(", ");
    say(T(`En yüksek open interest <b>${oi[0].s}</b> (${fmt.big(oi[0].oi)} USDC) ve <b>${oi[1].s}</b>. 24 saatin en güçlüsü <b>${best.s}</b> (${fmt.pct(best.c)}). Funding'i en yüksek <b>${hot.s}</b> (${G.fmtFunding(hot.f)}/saat): long'lar ödüyor. Funding negatif olanlar: ${neg.map((c) => c.s).join(", ") || "yok"}. Kategoriler: ${cats}. Bir piyasa seçersen giriş, stop ve hedef seviyelerini hesaplarım.`,
      `Highest open interest: <b>${oi[0].s}</b> (${fmt.big(oi[0].oi)} USDC) and <b>${oi[1].s}</b>. Strongest over 24h: <b>${best.s}</b> (${fmt.pct(best.c)}). Highest funding: <b>${hot.s}</b> (${G.fmtFunding(hot.f)}/h), longs are paying. Negative funding: ${neg.map((c) => c.s).join(", ") || "none"}. Categories: ${cats}. Pick one and I'll compute entry, stop and target.`));
  });
  const whyStop = () => think(700, (d) => {
    d.remove();
    if (!prop) return say(T("Henüz bir öneri yok. Bir parite seçerek plan hazırlayabilirsin.", "No proposal yet. Let's plan a pair first."));
    const src = prop.sample ? T(" Mumlar örnek veri.", " The candles are sample data.") : "", tfl = G.TF_LABEL[G.HZ_TF[prop.horizon]], mult = fmt.usd(prop.stopAtr, 1);
    say(T(`Stop girişten ${fmt.price(prop.dist)} USDC uzakta: ${tfl} grafikteki son 14 mumun ortalama aralığı × ${mult}. Çarpanı planından değiştirebilirsin. Bu hesapta likidasyon haritası kullanılmıyor ve sert bir hareket stopu yine de çalıştırabilir.${src}`,
      `The stop is ${fmt.price(prop.dist)} USDC from entry: the average range of the last 14 candles on the ${tfl} chart × ${mult}. You can change the multiplier in your plan. The liquidation map isn't used here, and a sharp move can still hit the stop.${src}`));
  });

  // ---- Proposal engine (demo rules on real or sample candles) ----
  // The reasons shown to the user are built from the same values that pick the side and the stop.
  const CROWD_FUNDING = 0.0015, MA_N = 50, MA_GAP = -1.5; // funding in % per hour
  const explain = ({ c, data, hz, gap, n, below, crowded, side, dist, stopAtr }) => {
    const met = (v) => (v ? T("sağlandı", "met") : T("sağlanmadı", "not met"));
    const candles = data.sample ? T(" (örnek mum verisi)", " (sample candles)") : "";
    const crowd = c.live ? "" : T(" (örnek veri)", " (sample data)");
    const why = side === "long" ? T("Short koşullarının hiçbiri sağlanmadı; varsayılan yön: long.", "Neither short rule was met, so the default side is long.")
      : below && crowded ? T("Her iki short koşulu da sağlandı; yön: short.", "Both short rules were met, so the side is short.")
      : T(`Short için tek koşul yeterli: ${below ? "fiyat koşulu" : "funding koşulu"} sağlandı.`, `One rule is enough for a short: the ${below ? "price" : "crowding"} rule was met.`);
    return [
      T(`Fiyat, ${G.TF_LABEL[hz]} grafikte son ${n} mumun ortalamasına göre ${fmt.pct(gap)}${candles}. Fiyat koşulu (${fmt.pct(MA_GAP)} altı): ${met(below)}.`,
        `Price is ${fmt.pct(gap)} from its ${n}-candle average on the ${G.TF_LABEL[hz]} chart${candles}. Price rule (below ${fmt.pct(MA_GAP)}): ${met(below)}.`),
      T(`Funding saatlik ${G.fmtFunding(c.f)}${crowd}. Funding koşulu (saatlik ${G.fmtFunding(CROWD_FUNDING)} üstü, yani long'lar yüksek ücret ödüyor): ${met(crowded)}.`,
        `Funding is ${G.fmtFunding(c.f)} per hour${crowd}. Crowding rule (funding above ${G.fmtFunding(CROWD_FUNDING)} per hour, longs paying a high fee): ${met(crowded)}.`),
      why,
      T(`Stop girişten ${fmt.price(dist)} USDC uzakta: son 14 mumun ortalama aralığı × ${fmt.usd(stopAtr, 1)} (senin ayarın)${candles}.`,
        `The stop is ${fmt.price(dist)} USDC from entry: the average range of the last 14 candles × ${fmt.usd(stopAtr, 1)} (your setting)${candles}.`),
    ];
  };
  const propose = (s) => {
    sym = s; prop = null; $("#proposal-slot").innerHTML = ""; drawChart(); drawRight();
    think(1200, async (d) => {
      const { horizon, stopAtr } = plan, hz = G.HZ_TF[horizon];
      const c = G.coin(s), data = await G.getCandles(s, hz); d.remove();
      const recent = data.slice(-MA_N), n = recent.length, ma = recent.reduce((a, x) => a + x.close, 0) / n;
      const entry = c.live ? c.p : data.at(-1).close, gap = (entry / ma - 1) * 100;
      const below = gap < MA_GAP, crowded = c.f > CROWD_FUNDING;
      const side = below || crowded ? "short" : "long", dist = G.avgRange(data) * stopAtr;
      prop = { ...G.buildOrder({ sym: s, side, entry, dist, rr: plan.rr }, plan), horizon, stopAtr, dist, sample: !!data.sample };
      reasons = explain({ c, data, hz, gap, n, below, crowded, side, dist, stopAtr });
      say(T(`<b>${c.s}</b> için bir ${side} fırsatı var. Ayrıntılar grafiğin altında; onaylarsan emir sanal hesaba gönderilir.`, `There's a ${side} setup on <b>${c.s}</b>. Details are under the chart; approve and the order goes to the paper account.`));
      renderProp(); drawChart();
    });
  };

  // Always checked against the current plan, both when the card is drawn and again on approval.
  const gate = (p) => {
    const open = orders.filter((o) => o.state === "open");
    return G.riskGate(p, plan, open.length, open.reduce((s, o) => s + o.riskUsd, 0))
      .concat({ id: "fresh", ok: p.horizon === plan.horizon && p.stopAtr === plan.stopAtr, text: B("Güncel vade ve stop ayarı", "Current horizon and stop setting") });
  };
  const renderProp = () => {
    const p = prop, checks = gate(p), ok = G.gatePassed(checks);
    const rrs = [...new Set([1, 1.25, 1.5, 2].map((k) => +(plan.rr * k).toFixed(1)))];
    $("#proposal-slot").innerHTML = `<div class="proposal">
      <header><h3>${p.sym}-PERP · <span class="${p.side === "long" ? "up" : "down"}">${side$(p.side)}</span> · ${G.HZ_NAME[p.horizon]}</h3><span class="badge ${ok ? "badge-ok" : "badge-bad"}">${ok ? T("Risk kontrolünden geçti", "Risk gate passed") : T("Risk kontrolü reddetti", "Risk gate rejected")}</span></header>
      <div class="lv"><div class="en"><span>${T("Giriş", "Entry")}</span><b>${fmt.price(p.entry)}</b></div><div class="st"><span>Stop</span><b>${fmt.price(p.stop)}</b></div><div class="tg"><span>${T("Hedef", "Target")}</span><b>${fmt.price(p.target)}</b></div><div><span>R:R</span><b>${fmt.rr(p.rr)}</b></div></div>
      <div class="lv"><div><span>${T("Büyüklük", "Size")}</span><b>${fmt.qty(p.qty)} ${p.sym}</b></div><div><span>${T("Pozisyon", "Notional")}</span><b>${fmt.money(p.notional)} USDC</b></div><div><span>Risk</span><b>${fmt.money(p.riskUsd)} USDC</b></div><div><span>${T("Kazanç", "Reward")}</span><b class="up">+${fmt.money(p.riskUsd * p.rr)} USDC</b></div></div>
      <ul class="why">${reasons.map((r) => `<li>${r}</li>`).join("")}</ul>
      <div class="gate">${checks.map((c) => `<span class="${c.ok ? "" : "no"}">${c.ok ? "✓" : "✕"} ${G.tx(c.text)}</span>`).join("")}</div>
      <div class="actions">
        <button class="btn btn-primary" id="p-ok" ${ok ? "" : "disabled"}>${T("Onayla ve gönder", "Approve & send")}</button>
        <div class="segment" role="group" aria-label="R:R">${rrs.map((v) => `<button type="button" data-rr="${v}" aria-pressed="${Math.abs(p.rr - v) < 0.05}">${fmt.rr(v)}</button>`).join("")}</div>
        ${ok ? "" : `<button class="btn" id="p-redo">${T("Güncel planla yeniden hesapla", "Recalculate with current plan")}</button>`}
        <button class="btn btn-ghost" id="p-no">${T("İptal", "Cancel")}</button>
      </div></div>`;
    $("#p-ok").onclick = approve;
    if (!ok) $("#p-redo").onclick = () => propose(p.sym);
    $("#p-no").onclick = () => {
      G.log.add({ mode: "asistan", kind: "no", sym: p.sym, side: p.side, title: B(`Asistan · ${p.sym} iptal edildi`, `Assistant · ${p.sym} cancelled`), why: B("Kullanıcı öneriyi iptal etti. Emir gönderilmedi.", "The user cancelled the proposal. No order sent."), checks: [B("Kullanıcı iptali", "User cancelled")] });
      prop = null; $("#proposal-slot").innerHTML = ""; drawChart(); say(T("Öneri iptal edildi ve karar kaydına işlendi.", "Done, cancelled and logged."));
    };
    $("#proposal-slot").querySelectorAll("[data-rr]").forEach((b) => (b.onclick = () => {
      p.rr = +b.dataset.rr; p.target = G.targetFor(p, p.rr);
      renderProp(); drawChart();
    }));
  };

  const approve = () => {
    const p = prop; if (!p) return;
    const checks = gate(p);
    if (!G.gatePassed(checks)) {
      G.log.add({ mode: "asistan", kind: "no", sym: p.sym, side: p.side, title: B(`Asistan · ${p.sym} reddedildi`, `Assistant · ${p.sym} rejected`), why: B("Onay anındaki risk kontrolü geçmedi. Emir gönderilmedi.", "The risk check at approval failed. No order sent."), checks: G.gateLog(checks) });
      G.toast(T("Emir gönderilmedi: güncel risk ayarlarına uymuyor.", "Order not sent: it doesn't fit your current risk settings."));
      return renderProp();
    }
    orders.unshift({ ...p, state: "open" });
    G.log.add({ mode: "asistan", kind: "ok", sym: p.sym, side: p.side, title: B(`Asistan · ${p.sym} ${p.side} onaylandı`, `Assistant · ${p.sym} ${p.side} approved`),
      why: B(`Kullanıcı onayıyla sanal hesaba gönderildi. Giriş ${p.entry}, stop ${p.stop.toPrecision(6)}, hedef ${p.target.toPrecision(6)}.`, `Sent to the paper account after user approval. Entry ${p.entry}, stop ${p.stop.toPrecision(6)}, target ${p.target.toPrecision(6)}.`),
      checks: [...G.gateLog(checks), B("Kullanıcı onayı", "User approval")] });
    G.toast(T(`<b>${p.sym}</b> emri sanal hesaba gönderildi`, `<b>${p.sym}</b> order sent · paper`));
    say(T('Emir gönderildi. Stop ve hedef emirleri de bekliyor. Kararı <a href="kayit.html">karar kaydına</a> yazdım.', 'Order sent, with stop and target orders resting. I wrote the decision to the <a href="kayit.html">decision log</a>.'));
    prop = null; $("#proposal-slot").innerHTML = ""; drawQueue(); drawChart();
  };
  const drawQueue = () => {
    $("#q-count").textContent = orders.length ? `${orders.length} ${T("emir", orders.length > 1 ? "orders" : "order")}` : "";
    $("#queue").innerHTML = orders.length ? orders.map((o, i) => `<div class="q-item"><div class="meta"><b>${o.sym}-PERP · <span class="${o.side === "long" ? "up" : "down"}">${side$(o.side)}</span></b><small>${T("giriş", "entry")} ${fmt.price(o.entry)} · stop ${fmt.price(o.stop)} · ${T("hedef", "target")} ${fmt.price(o.target)}</small></div><div class="actions"><span class="badge ${o.state === "open" ? "badge-ok" : "badge-muted"}">${o.state === "open" ? T("açık", "open") : T("kapandı", "closed")}</span>${o.state === "open" ? `<button class="btn btn-sm btn-ghost" data-close="${i}">${T("Kapat", "Close")}</button>` : ""}</div></div>`).join("") : `<p class="empty">${T("Henüz onaylanan emir yok.", "No approved orders yet.")}</p>`;
    $("#queue").querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => { const o = orders[b.dataset.close]; o.state = "closed"; G.log.add({ mode: "asistan", kind: "info", sym: o.sym, side: o.side, title: B(`Asistan · ${o.sym} elle kapatıldı`, `Assistant · ${o.sym} closed manually`), why: B("Kullanıcı pozisyonu piyasa fiyatından kapattı.", "The user closed the position at market."), checks: [B("Kullanıcı isteği", "User request")] }); drawQueue(); }));
  };

  $("#composer").onsubmit = (e) => {
    e.preventDefault();
    const v = $("#msg").value.trim(); if (!v) return; $("#msg").value = "";
    say(esc(v), "user");
    const hit = G.COINS.find((c) => new RegExp(`\\b${c.s}\\b`, "i").test(v));
    if (hit) return propose(hit.s);
    if (/özet|piyasa|durum|summary|market/i.test(v)) return summary();
    if (/stop|neden|why/i.test(v)) return whyStop();
    think(700, (d) => { d.remove(); say(T("Bir parite yaz (örn. BTC, SOL); verileri inceleyip işlem planı hazırlayayım. Plan ayarların solda.", "Name a pair (e.g. BTC, SOL) and I'll build a plan from the data. Your plan settings are on the left.")); });
  };

  let lastHz = "swing";
  const onPlan = (st) => {
    if (!ready) return;
    if (st.horizon !== lastHz) { lastHz = st.horizon; tf = G.HZ_TF[st.horizon]; drawTf(); drawChart(); }
    quick();
    if (prop) renderProp(); // an open proposal is re-checked against the new settings
  };
  G.ready.then(() => {
    plan = G.planPicker($("#picker"), { pairLimit: 10, value: { pairs: ["BTC", "ETH", "SOL"], horizon: "swing" }, onChange: onPlan });
    tf = G.HZ_TF[plan.horizon];
    ready = true; idle(); drawTf(); drawChart(); drawRight(); drawQueue(); quick();
    say(T(`Merhaba. Planın: <b>${plan.pairs.join(", ")}</b>, ${G.HZ_NAME[plan.horizon].toLowerCase()}, en az ${fmt.rr(plan.rr)}. Hangi pariteyi inceleyeyim?`, `Hi. Your plan: <b>${plan.pairs.join(", ")}</b>, ${G.HZ_NAME[plan.horizon].toLowerCase()}, min ${fmt.rr(plan.rr)}. Which pair should I look at?`));
 
    // Opened from the markets page with ?sym=: look at that market straight away.
    const want = new URLSearchParams(location.search).get("sym");
    if (want && G.coin(want)) { say(esc(T(`${want} için plan hazırla`, `Plan a ${want} trade`)), "user"); propose(G.coin(want).s); }
  });
})();
