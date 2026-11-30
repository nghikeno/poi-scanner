# Called by run.js: reads the candles of every instrument, runs the two TESTED setups with exactly the backtest
# settings, and prints the entry signals of the last closed candles as JSON.
#   Daily setup: Daily zones -> 1H entry, break of structure or W/M, fresh zones only (first touch), target within 1R-4R
#   4H setup:    4H zones -> 15m entry, W/M only, 4H and 1H EMA 50/100/200 lined up with the trade, target within 1R-4R
import json, sys
import engine as Y

SETUPS = {
    'D':  dict(ent='60', tA='1D', tB='1W', tW='1W', wBlock=False, warm='240', sigMode=0, maxRR=4, bosZone=True, maxTouch=1, use2=False),
    '4H': dict(sigMode=1, maFilter={'4h': 'stack', '1h': 'stack'}, maxRR=4, bosZone=True),
}
ENT_SEC = {'D': 3600, '4H': 900}

SEC = {'15': 900, '60': 3600, '240': 14400, '1D': 86400, '1W': 604800}

def with_forming(D, now, ent):
    """The backtest saw the candle that is still forming on every timeframe except the entry one (it only uses its
    open time, never its prices). The live candles are closed ones only, so a placeholder is added for each."""
    out = {}
    for k, v in D.items():
        v = list(v)
        if k != ent and v:
            t = v[-1][0] + SEC[k]
            if t <= now < t + SEC[k]: c = v[-1][4]; v.append([t, c, c, c, c])
        out[k] = v
    return out

def main():
    raw = json.load(open(sys.argv[1]))
    now = raw.pop('_now')
    out = []
    for sym, D0 in raw.items():
        if not D0.get('15') or not D0.get('60') or len(D0['60']) < 300: continue
        Y.SPREAD[sym] = round(0.05 * Y.atr_rma(D0['15'])[-1], 6) if len(D0['15']) > 20 else 0
        for name, kw in SETUPS.items():
            kw = dict(kw, live=True)
            D = with_forming(D0, now, kw.get('ent', '15'))
            Y._cache.clear(); Y._cache[sym] = D
            if name == 'D' and len(D['1D']) < 300: kw['warm'] = False     # as in the backtest for short histories
            try:
                trades, pending, pos = Y.run(sym, **kw)
            except Exception as e:
                out.append(dict(sym=sym, setup=name, error=str(e))); continue
            E = D[kw.get('ent', '15')]
            last = E[-1][0]
            for x, state in ((pending, 'signal'), (pos, 'open')):
                if not x: continue
                if last - x['sigT'] > 3 * ENT_SEC[name]: continue          # only fresh signals (a missed run is caught up)
                arm = x.get('arm') or (x.get('extra') or {}).get('arm') or {}
                out.append(dict(sym=sym, setup=name, state=state, sigT=x['sigT'], dir=x['dir'], why=x['why'],
                                entry=x.get('sigClose', x.get('entry')), stop=x['stop'], tp=x['tp'],
                                zt=arm.get('zt'), zb=arm.get('zb'), zfl=arm.get('zfl')))
    print(json.dumps(out))

if __name__ == '__main__':
    main()
