// POI zone alerts for the whole watchlist -> Telegram.
// Runs every 5 minutes (GitHub Actions, started by cron-job.org). Needs TELEGRAM_TOKEN and TELEGRAM_CHAT_ID.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const { connect, candles, resolveCodes, loadSymbol } = require('./data.js');
const { allPois, poiTouches } = require('./bos.js');
const { allZones } = require('./zones.js');
const { check, ENTRY_TF } = require('./alerts.js');

const WATCHLIST = [
  'VOLATILITY_75_INDEX', 'VOLATILITY_75_1S_INDEX', 'VOLATILITY_25_INDEX', 'VOLATILITY_10_INDEX', 'VOLATILITY_25_1S_INDEX',
  'VOLATILITY_100_INDEX', 'VOLATILITY_50_1S_INDEX', 'VOLATILITY_10_1S_INDEX', 'VOLATILITY_15_INDEX', 'VOLATILITY_100_1S_INDEX',
  'VOLATILITY_30_1S_INDEX', 'VOLATILITY_15_1S_INDEX', 'VOLATILITY_90_1S_INDEX', 'VOLATILITY_50_INDEX', 'VOLATILITY_150_1S_INDEX',
  'VOLATILITY_30_INDEX', 'VOLATILITY_5_INDEX', 'VOLATILITY_5_1S_INDEX', 'VOLATILITY_90_INDEX', 'STEP_INDEX', 'BOOM_500_INDEX', 'XAUUSD',
];
const STATE = path.join(__dirname, 'state.json');
const LOCAL = 2 * 3600;                                    // Windhoek time (UTC+2)
// which zones give TOUCH alerts: Weekly, Daily, 4H and 1H (no alerts for 15m zones). Approaching / broken alerts are switched off.
const ALERT_TFS = (process.env.ALERT_TFS || 'W,D,4H,1H').split(',');
const ALERT_FLIPPED = process.env.ALERT_FLIPPED === 'true';
// which POIs (point of interest after a break of structure) give TOUCH alerts. Add 5m, 3m or 1m here for lower timeframes.
const POI_TFS = (process.env.POI_TFS || 'W,D,4H,1H,15m').split(',');

const short = tv => tv.replace(/^VOLATILITY_(\d+)_1S_INDEX$/, 'V$1(1s)').replace(/^VOLATILITY_(\d+)_INDEX$/, 'V$1')
  .replace('STEP_INDEX', 'Step Index').replace('BOOM_500_INDEX', 'Boom 500').replace('XAUUSD', 'Gold');
const tm = t => new Date((t + LOCAL) * 1000).toISOString().slice(5, 16).replace('T', ' ').replace(/^(\d\d)-(\d\d)/, '$2/$1');
const dec = v => Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 10 ? 3 : 4;
const px = v => v == null ? '-' : v.toLocaleString('en-US', { minimumFractionDigits: dec(v), maximumFractionDigits: dec(v) });
const tfName = { W: 'Weekly', D: 'Daily', '4H': '4H', '1H': '1H' };
function zoneTxt(z) {
  return `${tfName[z.tf]} ${z.kind === 1 ? 'demand' : 'supply'}${z.fl ? ' (flipped)' : ''} ${px(z.bot)} - ${px(z.top)}` +
    (z.also && z.also.length ? ` (also ${z.also.join(', ')})` : '');
}
function poiMessage(tv, e) {
  const p = e.p, nm = { W: 'Weekly', D: 'Daily' }[p.tf] || p.tf;
  return `🔵 <b>${short(tv)} touched POI</b>\n${nm} POI (${p.kind === 1 ? 'buy' : 'sell'}) ${px(p.bot)} - ${px(p.top)}` +
    (p.also.length ? ` (also ${p.also.join(', ')})` : '') + `\nAfter a ${nm} break of structure ${p.kind === 1 ? 'up' : 'down'} at ${px(p.bos)}. Price ${px(e.price)}.\n${link(tv)}`;
}
const link = tv => `https://www.tradingview.com/chart/?symbol=DERIV%3A${tv}`;

function message(tv, e) {
  const n = short(tv), z = e.z, side = z.kind === 1 ? 'BUY' : 'SELL';
  if (e.type === 'near') return `🟡 <b>${n} approaching zone</b>\n${zoneTxt(z)}\nPrice ${px(e.price)} is ${px(e.d)} away.\n${link(tv)}`;
  if (e.type === 'touch') return `🟠 <b>${n} touched zone</b>\n${zoneTxt(z)}\nPrice ${px(e.price)}. Watch the ${ENTRY_TF[z.tf]} chart for ${z.kind === 1 ? 'a W' : 'an M'}.\n${link(tv)}`;
  if (e.type === 'broken') return `⚫ <b>${n} zone broken</b>\n${zoneTxt(z)}\nA ${tfName[z.tf]} candle closed through it (close ${px(e.price)}). Setup cancelled.\n${link(tv)}`;
  const chk = [];
  chk.push((e.rr != null && e.rr >= 1 ? '✅' : '❌') + ` reward:risk ${e.rr == null ? 'unknown' : e.rr.toFixed(2)} (minimum 1)`);
  if (z.tf === '4H') chk.push((e.rr != null && e.rr <= 4 ? '✅' : '❌') + ' target within 4R');
  chk.push((e.trend === z.kind ? '✅ with' : e.trend === 0 ? '❌ range on' : '❌ against') + ` the ${tfName[z.tf]} trend`);
  return `🟢 <b>${n} ${side} - ${z.kind === 1 ? 'W' : 'M'} complete</b>\n${zoneTxt(z)}\n` +
    `${ENTRY_TF[z.tf]} candle closed beyond the neckline ${px(e.neck)} at ${tm(e.at + ({ '4H': 14400, '1H': 3600, '15m': 900, '5m': 300 })[ENTRY_TF[z.tf]])}.\n` +
    `Entry ≈ ${px(e.entry)}\nStop ${px(e.stop)}\nTarget ${px(e.tp)}\n` + chk.join('\n') + `\nCheck the chart first:\n${link(tv)}`;
}

// ENTRY signal from the backtested engine (signals.py = the same code and settings as the backtest)
const SETUP = { D: { name: 'Daily setup', zone: 'Daily', ent: '1H', sec: 3600 }, '4H': { name: '4H setup', zone: '4H', ent: '15m', sec: 900 } };
function sigMessage(tv, g) {
  const n = short(tv), S = SETUP[g.setup], buy = g.dir === 1;
  const risk = Math.abs(g.entry - g.stop), rr = risk ? Math.abs(g.tp - g.entry) / risk : 0;
  const how = g.why.startsWith('BOS') ? `closed ${buy ? 'above the last swing high' : 'below the last swing low'} (break of structure)`
    : `closed beyond the neckline (${buy ? 'W' : 'M'} complete)`;
  const zone = g.zt != null ? `${S.zone} ${buy ? 'demand' : 'supply'}${g.zfl ? ' (flipped)' : ''} ${px(g.zb)} - ${px(g.zt)}` : `${S.zone} zone`;
  return `🟢 <b>${n} ${buy ? 'BUY' : 'SELL'} - ${S.name}</b>\n${zone}\n` +
    `${S.ent} candle ${how} at ${tm(g.sigT + S.sec)}.` + (g.state === 'open' ? ' (signal from an earlier check - price may have moved)' : '') + '\n' +
    `Entry ≈ ${px(g.entry)}\nStop ${px(g.stop)}\nTarget ${px(g.tp)}\n` +
    `✅ reward:risk ${rr.toFixed(2)} (1R - 4R)\n✅ ${S.zone} trend` + (g.setup === '4H' ? ' and 4H + 1H EMAs lined up' : ', first touch of the zone') +
    `\nSame rules as the backtest. Check the chart first:\n${link(tv)}`;
}

async function send(text) {
  if (process.env.DRY_RUN) { console.log('---- MESSAGE ----\n' + text); return; }
  // Telegram's connection sometimes drops for a moment: try up to 4 times, never stop the whole run
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      });
      if (r.ok) return;
      console.log('telegram error', r.status, await r.text());
      if (r.status < 500 && r.status !== 429) return;
    } catch (e) { console.log('telegram send failed, try', k + 1, e.cause ? e.cause.code : e.message); }
    await new Promise(res => setTimeout(res, [3000, 10000, 30000][k] || 0));
  }
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
  state.sym = state.sym || {};
  if (process.env.SEND_TEST === 'true') await send('✅ Test message from your POI zone alerts. Telegram is set up correctly.');
  let api;
  try { api = await connect(); }
  catch (e) {
    // Deriv's server could not be reached even after 3 tries: skip this run quietly (the next run is 5 minutes later).
    // Only if it stays down for more than 2 hours is a Telegram message sent.
    if (!state.connDown) state.connDown = now;
    if (now - state.connDown > 7200 && (!state.lastError || now - state.lastError > 7200)) {
      await send('❌ POI alerts: Deriv\'s data server has not been reachable for over 2 hours. Alerts resume when it is back.'); state.lastError = now;
    }
    fs.writeFileSync(STATE, JSON.stringify(state));
    console.log('Deriv not reachable, run skipped:', e.message);
    return;
  }
  delete state.connDown;
  const codes = await resolveCodes(api, WATCHLIST); api.close();
  const errors = [], msgs = [], missing = [], loading = []; let ok = 0;
  const queue = WATCHLIST.slice();
  const engineIn = {};
  async function worker() {
    let a;
    try { a = await connect(); } catch (e) { errors.push('connection: ' + e.message); return; }
    try {
      while (queue.length) {
        const tv = queue.shift();
        if (!codes[tv]) { missing.push(short(tv)); continue; }
        try {
          const bars = await loadSymbol(a, codes[tv], now, tv);
          const zones = allZones(bars).filter(z => ALERT_TFS.includes(z.tf) && (ALERT_FLIPPED || !z.fl));
          const st = state.sym[tv] || (state.sym[tv] = {});
          // zone alerts: only 'touched zone' is sent. Entry signals (trade ready) come from the backtested engine below.
          if (bars.full) for (const e of check(bars, zones, st, now)) if (e.type === 'touch') msgs.push(message(tv, e));   // only TOUCH alerts (no approaching / broken), once the history is complete
          // POI touch alerts (break of structure + point of interest), same rules as the indicator
          if (POI_TFS.includes('3m')) bars['3m'] = (await candles(a, codes[tv], 180, 1000)).filter(x => x[0] + 180 <= now).sort((x, y) => x[0] - y[0]);
          if (POI_TFS.includes('1m')) bars['1m'] = (await candles(a, codes[tv], 60, 1000)).filter(x => x[0] + 60 <= now).sort((x, y) => x[0] - y[0]);
          if (bars.full) for (const e of poiTouches(bars, allPois(bars, POI_TFS), st, now)) msgs.push(poiMessage(tv, e));
          if (bars.full && bars.m15full && /^VOLATILITY_/.test(tv))
            engineIn[tv] = { '15': bars['15m'], '60': bars['1H'], '240': bars['4H'], '1D': bars.D, '1W': bars.W };
          else loading.push(short(tv));
          ok++;
        } catch (e) { errors.push(`${short(tv)}: ${e.message}`); }
      }
    } finally { a.close(); }
  }
  await Promise.all([worker(), worker()]);
  // entry signals: the tested Daily and 4H setups (Volatility indices only - that is what was backtested)
  state.sent = state.sent || {};
  for (const [k, t] of Object.entries(state.sent)) if (now - t > 7 * 86400) delete state.sent[k];
  if (Object.keys(engineIn).length) {
    try {
      const f = path.join(os.tmpdir(), 'engine_in.json');
      fs.writeFileSync(f, JSON.stringify({ _now: now, ...engineIn }));
      const sigs = JSON.parse(execFileSync('python3', [path.join(__dirname, 'signals.py'), f], { maxBuffer: 1 << 24 }).toString());
      for (const g of sigs) {
        if (g.error) { errors.push(`${short(g.sym)} ${g.setup}: ${g.error}`); continue; }
        const k = `${g.sym}|${g.setup}|${g.sigT}`;
        if (state.sent[k]) continue;
        state.sent[k] = now; msgs.push(sigMessage(g.sym, g));
      }
    } catch (e) { errors.push('engine: ' + e.message.slice(0, 200)); }
  }
  for (const m of msgs) await send(m);
  // daily "still running" message: the first run after 06:00 Windhoek time
  const day = new Date((now + LOCAL) * 1000).toISOString().slice(0, 10), hour = new Date((now + LOCAL) * 1000).getUTCHours();
  if (hour >= 6 && state.heartbeat !== day) {
    await send(`✅ POI alerts running. Watching ${ok} of ${WATCHLIST.length} instruments.` + (missing.length ? `\nNot on Deriv's public data feed: ${missing.join(', ')}` : '') + (errors.length ? `\nProblems: ${errors.join('; ')}` : ''));
    state.heartbeat = day;
  }
  if (ok === 0 && (!state.lastError || now - state.lastError > 7200)) {
    await send(`❌ POI alerts could not read any data: ${errors.slice(0, 3).join('; ')}`); state.lastError = now;
  }
  fs.writeFileSync(STATE, JSON.stringify(state));
  console.log(`done: ${ok} ok, still loading history: ${loading.join(', ')}, ${msgs.length} alerts, missing: ${missing.join(', ')}, errors: ${errors.join('; ')}`);
}
main().catch(e => { console.error(e); process.exit(1); });
