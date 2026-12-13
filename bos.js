// BREAK OF STRUCTURE (BOS) + POINT OF INTEREST (POI) - the same rules as the TradingView indicator and the thefreechart script.
//  - swing = higher/lower than 2 candles on each side; a BOS = a candle CLOSE beyond the swing's wick
//  - in a downtrend the level to break upwards is the PROTECTED high: the last swing high before the BOS candle (where
//    the breaking move started); in an uptrend the protected low. Otherwise the first swing high (low) after the last BOS, until a candle closes beyond it.
//  - POI = the opposite swing just BEFORE the broken swing, from its wick to the body edge; gone once a candle closes through it
//  - where POIs of two timeframes overlap, the SMALLER (lower timeframe) one is kept and tagged "also 4H" etc.
'use strict';
const { atr } = require('./zones.js');

const RANK = { W: 7, D: 6, '4H': 5, '1H': 4, '15m': 3, '5m': 2, '3m': 1, '1m': 0 };

// b = [[time, open, high, low, close], ...] closed candles, oldest first
function bosOf(b) {
  const n = b.length;
  if (n < 20) return null;
  const a = atr(b);
  const H = i => b[i][2], L = i => b[i][3], C = i => b[i][4];
  const bodyHi = i => Math.max(b[i][1], b[i][4]), bodyLo = i => Math.min(b[i][1], b[i][4]);
  const ph = [], pl = [];
  let trend = 0, pH = null, pL = null, lH = -1, lL = -1, last = null;
  for (let i = 5; i < n; i++) {
    const s = i - 2;
    if (H(s) > Math.max(H(s - 2), H(s - 1), H(s + 1), H(s + 2))) ph.push(s);   // peak: 2 lower highs on each side
    if (L(s) < Math.min(L(s - 2), L(s - 1), L(s + 1), L(s + 2))) pl.push(s);   // trough: 2 higher lows on each side
    let up = null, dn = null;
    if (trend === -1 && pH !== null) up = pH;
    else for (let q = ph.length - 1; q >= 0 && ph[q] >= lH; q--) up = ph[q];   // the FIRST swing high after the last BOS (a wick beyond it without a close does not move it)
    if (trend === 1 && pL !== null) dn = pL;
    else for (let q = pl.length - 1; q >= 0 && pl[q] >= lL; q--) dn = pl[q];   // the FIRST swing low after the last BOS
    if (up !== null && C(i) > H(up)) {
      let m = up; for (let k = up; k <= i; k++) if (L(k) < L(m)) m = k;
      if (pl.length && pl[pl.length - 1] > up) m = pl[pl.length - 1];   // protect the last swing low before the BOS candle
      let poi = null;
      for (let q = pl.length - 1; q >= 0; q--) if (pl[q] < up) { const p = pl[q]; poi = { t: b[p][0], bot: L(p), top: Math.max(Math.min(bodyLo(p - 1), bodyLo(p), bodyLo(p + 1)), L(p) + 0.05 * a) }; break; }
      last = { dir: 1, lvl: H(up), t1: b[up][0], t2: b[i][0], i2: i, poi };
      pL = m; pH = null; lH = i; trend = 1;
    } else if (dn !== null && C(i) < L(dn)) {
      let m = dn; for (let k = dn; k <= i; k++) if (H(k) > H(m)) m = k;
      if (ph.length && ph[ph.length - 1] > dn) m = ph[ph.length - 1];   // protect the last swing high before the BOS candle
      let poi = null;
      for (let q = ph.length - 1; q >= 0; q--) if (ph[q] < dn) { const p = ph[q]; poi = { t: b[p][0], top: H(p), bot: Math.min(Math.max(bodyHi(p - 1), bodyHi(p), bodyHi(p + 1)), H(p) - 0.05 * a) }; break; }
      last = { dir: -1, lvl: L(dn), t1: b[dn][0], t2: b[i][0], i2: i, poi };
      pH = m; pL = null; lL = i; trend = -1;
    }
  }
  if (!last) return { trend: 0, bos: null, zones: { sup: null, dem: null } };
  if (last.poi) for (let k = last.i2 + 1; k < n; k++)
    if ((last.dir === 1 && C(k) < last.poi.bot - 0.25 * a) || (last.dir === -1 && C(k) > last.poi.top + 0.25 * a)) { last.poi = null; break; }
  // ZONES of this timeframe = the current structure range: the protected swing (whose move broke structure) and the
  // swing that has to be broken next (the first swing after the last BOS). Wick to body edge.
  const bh3 = s => Math.max(bodyHi(Math.max(s - 1, 0)), bodyHi(s), bodyHi(Math.min(s + 1, n - 1)));
  const bl3 = s => Math.min(bodyLo(Math.max(s - 1, 0)), bodyLo(s), bodyLo(Math.min(s + 1, n - 1)));
  const zSup = s => ({ kind: -1, top: H(s), bot: Math.min(bh3(s), H(s) - 0.05 * a), t: b[s][0], fl: false });
  const zDem = s => ({ kind: 1, bot: L(s), top: Math.max(bl3(s), L(s) + 0.05 * a), t: b[s][0], fl: false });
  const zones = { sup: null, dem: null };
  if (trend === 1 && pL !== null) {
    zones.dem = zDem(pL);
    let u = null; for (let q = ph.length - 1; q >= 0 && ph[q] >= lH; q--) u = ph[q];
    if (u !== null) zones.sup = zSup(u);
  }
  if (trend === -1 && pH !== null) {
    zones.sup = zSup(pH);
    let d = null; for (let q = pl.length - 1; q >= 0 && pl[q] >= lL; q--) d = pl[q];
    if (d !== null) zones.dem = zDem(d);
  }
  return { trend, bos: last, zones };
}

// the POIs of the given timeframes, with the overlap rule (smaller timeframe kept, tagged "also ...")
function allPois(bars, tfs) {
  const ps = [];
  for (const tf of Object.keys(RANK)) {
    if (!tfs.includes(tf)) continue;   // the overlap rule works among the alerted timeframes only
    const b = bars[tf];
    if (!b || !b.length) continue;
    const r = bosOf(b);
    if (r && r.bos && r.bos.poi) ps.push({ tf, kind: r.bos.dir, top: r.bos.poi.top, bot: r.bos.poi.bot, t: r.bos.poi.t, bos: r.bos.lvl, trend: r.trend, also: [] });
  }
  ps.sort((x, y) => RANK[y.tf] - RANK[x.tf]);   // highest timeframe first
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const A = ps[i], B = ps[j];
    if (A.kind === B.kind && A.top >= B.bot && A.bot <= B.top) { A.hidden = true; for (const t of [A.tf, ...A.also]) if (!B.also.includes(t)) B.also.push(t); }
  }
  return ps.filter(p => !p.hidden && tfs.includes(p.tf));
}

// TOUCH alerts: one message the first time price reaches a POI (checked on the 5m candles since the last run)
function poiTouches(bars, pois, st, now) {
  const ev = [];
  const live = bars.live || [];
  if (!live.length) return ev;
  const since = st.poiRun || now - 600;
  const recent = live.filter(b => b[0] + 300 > since);
  st.pois = st.pois || {};
  for (const [id, t] of Object.entries(st.pois)) if (now - t > 7 * 86400) delete st.pois[id];
  if (recent.length) {
    const hi = Math.max(...recent.map(b => b[2])), lo = Math.min(...recent.map(b => b[3]));
    const price = live[live.length - 1][4];
    for (const p of pois) {
      const id = `${p.tf}|${p.kind}|${p.t}`;
      if (st.pois[id]) continue;
      if (lo <= p.top && hi >= p.bot) { st.pois[id] = now; ev.push({ p, price }); }
    }
  }
  st.poiRun = now;
  return ev;
}

module.exports = { bosOf, allPois, poiTouches };
