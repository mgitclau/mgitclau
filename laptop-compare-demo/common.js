/* 對比頁 Demo 共用程式：資料存取、算分、百分位、分布、格式、機型表頭、權重滑桿。
 * 先載入 data.js（window.CMP_DATA），再載入本檔。三個方向的 Demo 都只透過 window.CMP 取資料，數字不在頁面裡寫死。 */
(function () {
  "use strict";
  const D = window.CMP_DATA;
  if (!D) throw new Error("請先載入 data.js");
  const qs = new URLSearchParams(location.search);
  const N = Math.min(4, Math.max(2, parseInt(qs.get("n") || "3", 10) || 3));

  const COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"];
  const SHORT = {
    "100318628635": "星Book Pro Air 14",
    "100273664723": "ThinkPad T14p",
    "100334084096": "MagicBook Pro 14",
    "100328523663": "ThinkPad X1 Carbon",
  };
  const laptops = D.laptops.slice(0, N).map((l, i) => ({ ...l, short: SHORT[l.id] || l.name, color: COLORS[i], slot: i }));
  const DIM_KEYS = D.dims.map((d) => d.key);
  const DIM_LABEL = Object.fromEntries(D.dims.map((d) => [d.key, d.label]));

  /* ---------- 權重（可被滑桿改；改了通知所有訂閱者） ---------- */
  const defaultWeights = { ...D.scenario.weights };
  let weights = { ...defaultWeights };
  const subs = new Set();
  function getWeights() { return { ...weights }; }
  function setWeights(w) { weights = { ...w }; subs.forEach((f) => f(getWeights())); }
  function resetWeights() { setWeights(defaultWeights); }
  function onWeights(f) { subs.add(f); return () => subs.delete(f); }

  /** 調一項，其他項依原比例分攤，保持整數、每項至少 1、總和 100（和系統權重抽屜同一個規則）。 */
  function adjustWeight(w, key, value) {
    value = Math.max(1, Math.min(100 - (DIM_KEYS.length - 1), Math.round(value)));
    const others = DIM_KEYS.filter((k) => k !== key);
    const rest = 100 - value;
    const sumOthers = others.reduce((s, k) => s + w[k], 0) || 1;
    const raw = others.map((k) => ({ k, v: (w[k] / sumOthers) * rest }));
    const out = { [key]: value };
    raw.forEach((r) => { out[r.k] = Math.max(1, Math.floor(r.v)); });
    let diff = 100 - DIM_KEYS.reduce((s, k) => s + out[k], 0);
    // 要加時從小數部分最大的先加；要減時從小數部分最小的先減（最接近被取整進位的那幾項）。
    const frac = (r) => r.v - Math.floor(r.v);
    const order = raw.slice().sort((a, b) => (diff > 0 ? frac(b) - frac(a) : frac(a) - frac(b)));
    let i = 0;
    while (diff !== 0 && i < 1000) {
      const k = order[i % order.length].k;
      if (diff > 0) { out[k] += 1; diff -= 1; } else if (out[k] > 1) { out[k] -= 1; diff += 1; }
      i++;
    }
    return out;
  }

  /* ---------- 算分 ---------- */
  /** 加權分（產品力）＝Σ 權重 × 維度分 ÷ 100，0～100。 */
  function score(l, w = weights) { return DIM_KEYS.reduce((s, k) => s + (w[k] * (l.dims[k] ?? 0)) / 100, 0); }
  /** 各維對總分的貢獻（加起來＝score）。 */
  function contrib(l, w = weights) { return Object.fromEntries(DIM_KEYS.map((k) => [k, (w[k] * (l.dims[k] ?? 0)) / 100])); }
  /** 依目前權重排名（1 起算），回傳新陣列。 */
  function ranked(w = weights) { return laptops.slice().sort((a, b) => score(b, w) - score(a, w)); }

  /* ---------- 全庫分布 ---------- */
  /** key 可以是原始欄位（rawMeta 的鍵，例如 battery_life_hours）或維度（dim_battery）。 */
  function values(key) { return D.dist[key].filter((v) => v !== null && v !== undefined && !Number.isNaN(v)); }
  function betterOf(key) { return key.startsWith("dim_") ? "high" : (D.rawMeta[key] && D.rawMeta[key].better) || "high"; }
  function valueOf(l, key) { return key.startsWith("dim_") ? l.dims[key.slice(4)] : l.raw[key]; }
  /**
   * 「贏過全庫幾 %」：0～100，越大越好（已依越高越好／越低越好換向）。
   * 同值算一半（中位排名），避免一大群同值時全部算贏。
   */
  function beats(key, v) {
    const arr = values(key); if (v === null || v === undefined || !arr.length) return null;
    const better = betterOf(key);
    let worse = 0, same = 0;
    for (const x of arr) { if (x === v) same++; else if (better === "high" ? x < v : x > v) worse++; }
    return ((worse + same / 2) / arr.length) * 100;
  }
  /** 「全庫前幾 %」（越小越好），例如 8 表示前 8%。 */
  function topPct(key, v) { const b = beats(key, v); return b === null ? null : Math.max(1, Math.round(100 - b)); }
  function quantile(key, q) {
    const arr = values(key).slice().sort((a, b) => a - b); if (!arr.length) return null;
    const pos = (arr.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return arr[lo] + (arr[hi] - arr[lo]) * (pos - lo);
  }
  /** 全庫最佳值（依方向）。 */
  function best(key) { const arr = values(key); return betterOf(key) === "high" ? Math.max(...arr) : Math.min(...arr); }
  /** 直方圖：bins 個區間，回傳 { min, max, step, counts[] }。min/max 預設用 P1～P99 避免極端值把圖壓扁。 */
  function histogram(key, bins = 32, range) {
    const arr = values(key);
    const min = range ? range[0] : quantile(key, 0.01), max = range ? range[1] : quantile(key, 0.99);
    const step = (max - min) / bins || 1;
    const counts = new Array(bins).fill(0);
    for (const x of arr) { let i = Math.floor((x - min) / step); if (i < 0) i = 0; if (i >= bins) i = bins - 1; counts[i]++; }
    return { min, max, step, counts, n: arr.length };
  }
  /** 同價位平均：售價在 price × (1 ± band) 之間的機型，該欄的平均與台數。 */
  function priceBand(key, price, band = 0.15) {
    const P = D.dist.price, V = D.dist[key]; let s = 0, c = 0;
    for (let i = 0; i < P.length; i++) {
      if (P[i] === null || V[i] === null || V[i] === undefined) continue;
      if (P[i] >= price * (1 - band) && P[i] <= price * (1 + band)) { s += V[i]; c++; }
    }
    return c ? { avg: s / c, n: c, lo: Math.round(price * (1 - band)), hi: Math.round(price * (1 + band)) } : null;
  }

  /* ---------- 需求清單 ---------- */
  /** 每台對每條需求：ok／warn／bad＋實際值。 */
  function reqStatus(l, req) {
    const v = l.raw[req.field];
    if (v === null || v === undefined) return { state: "unknown", value: null };
    const pass = req.op === "<=" ? v <= req.value : v >= req.value;
    if (pass) return { state: "ok", value: v };
    if (req.warn !== undefined && (req.op === ">=" ? v >= req.warn : v <= req.warn)) return { state: "warn", value: v };
    return { state: "bad", value: v };
  }

  /* ---------- 格式 ---------- */
  function twd(v) { return v === null || v === undefined ? "—" : Math.round(v).toLocaleString("zh-TW") + " 元"; }
  function fmt(key, v, withUnit = true) {
    if (v === null || v === undefined) return "—";
    if (key === "price") return twd(v);
    if (key.startsWith("dim_")) return String(Math.round(v));
    const m = D.rawMeta[key] || {};
    // 比例存成 0～1、單位寫 % 的欄位（例：長時間性能保持 0.911）→ 換成百分比顯示。
    if (m.unit === "%" && Math.abs(v) <= 1.5) v = v * 100;
    // 小數位跟著大小走：< 10 最多 2 位（1.09 公斤）、< 100 最多 1 位（7.9 小時）、其餘整數；尾端 0 去掉。
    const a = Math.abs(v);
    const dp = a >= 100 ? 0 : a >= 10 ? 1 : 2;
    const r = Math.round(v * 10 ** dp) / 10 ** dp;
    const s = a >= 1000 ? Math.round(r).toLocaleString("zh-TW") : String(r);
    return withUnit && m.unit ? `${s} ${m.unit}` : s;
  }
  function label(key) { return key.startsWith("dim_") ? DIM_LABEL[key.slice(4)] : (D.rawMeta[key] || {}).label || key; }
  function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  /* ---------- 共用畫面 ---------- */
  /** 畫對比抽屜外框，回傳內容容器。 */
  function mountDrawer(root, title = "對比") {
    root.innerHTML = `<div class="drawer"><div class="drawer-panel">
      <div class="drawer-head"><h2>${esc(title)}</h2><span class="count">${laptops.length} 台</span><span class="sp"></span>
        <button class="icon-btn" type="button" aria-label="關閉" title="Demo 裡不作用">✕</button></div>
      <div class="heads n${laptops.length}" data-heads></div>
      <div data-body></div></div></div>`;
    renderHeads(root.querySelector("[data-heads]"));
    return root.querySelector("[data-body]");
  }
  /** 機型表頭：照片、短名、售價、移除（Demo 不作用）。 */
  function renderHeads(el) {
    el.innerHTML = laptops.map((l) => `<div class="head" style="--c:${l.color}" title="${esc(l.name)}">
      <img src="${esc(l.photo)}" alt="" loading="lazy"><div class="meta"><span class="nm">${esc(l.short)}</span><span class="pr">${twd(l.raw.price)}</span></div>
      <button class="rm" type="button" title="Demo 裡不作用">移除</button></div>`).join("");
  }
  /** 權重滑桿：7 條；拉動即時 setWeights。回傳 { refresh }。 */
  function renderWeightSliders(el, { onChange } = {}) {
    el.classList.add("wsliders");
    el.innerHTML = DIM_KEYS.map((k) => `<div class="wrow"><label for="w-${k}">${DIM_LABEL[k]}</label>
      <input id="w-${k}" type="range" min="1" max="94" step="1" data-k="${k}"><output data-o="${k}"></output></div>`).join("");
    const refresh = () => {
      DIM_KEYS.forEach((k) => {
        const inp = el.querySelector(`[data-k="${k}"]`), out = el.querySelector(`[data-o="${k}"]`);
        if (document.activeElement !== inp) inp.value = weights[k];
        inp.style.setProperty("--p", ((weights[k] - 1) / 93) * 100 + "%");
        out.textContent = weights[k];
      });
    };
    // 拖動期間一律從「開始拖時的權重」分攤，不從上一步已取整的結果再分攤，否則來回拖會越拖越歪。
    let base = null;
    const start = (e) => { if (e.target.dataset && e.target.dataset.k) base = getWeights(); };
    const end = () => { base = null; };
    el.addEventListener("pointerdown", start);
    el.addEventListener("focusin", start);
    el.addEventListener("change", end);
    el.addEventListener("focusout", end);
    el.addEventListener("input", (e) => {
      const k = e.target.dataset.k; if (!k) return;
      setWeights(adjustWeight(base || getWeights(), k, +e.target.value));
      onChange && onChange(getWeights());
    });
    onWeights(refresh); refresh();
    return { refresh };
  }

  window.CMP = {
    data: D, N, laptops, COLORS, DIM_KEYS, DIM_LABEL, scenario: D.scenario, dims: D.dims, rawMeta: D.rawMeta,
    getWeights, setWeights, resetWeights, onWeights, adjustWeight, defaultWeights,
    score, contrib, ranked,
    values, valueOf, betterOf, beats, topPct, quantile, best, histogram, priceBand,
    reqStatus, twd, fmt, label, esc,
    mountDrawer, renderHeads, renderWeightSliders,
  };
})();
