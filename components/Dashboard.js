'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fetchAll } from '@/lib/fetchAll';
import { PLANTS, fmt, rs, ymd, addDays, dayLabel } from '@/lib/format';
import BarChart from './BarChart';
import DateRange from './DateRange';

const isLow = (i) => Number(i.min_stock) > 0 && Number(i.balance) <= Number(i.min_stock);

export default function Dashboard({ stock, indents, version, onLow, onCritical, onIndents, onProduct, onPlant, say }) {
  const [[from, to], setRange] = useState(() => { const t = ymd(new Date()); return [addDays(t, -6), t]; });
  const [firstDay, setFirstDay] = useState(null); // date of the first stock entry, for "All"
  const [data, setData] = useState(null);

  useEffect(() => {
    supabase.from('movements').select('created_at').order('created_at', { ascending: true }).limit(1)
      .then(({ data: r }) => setFirstDay(r?.[0] ? ymd(r[0].created_at) : null));
  }, [version]);

  useEffect(() => {
    let live = true;
    (async () => {
      const startTs = new Date(from + 'T00:00:00').toISOString();
      const endTs = new Date(addDays(to, 1) + 'T00:00:00').toISOString();
      const [d, v, o] = await Promise.all([
        supabase.from('daily_summary').select('*').gte('day', from).lte('day', to),
        supabase.rpc('stock_value_series', { d_from: from, d_to: to }),
        fetchAll(() => supabase.from('movements').select('code, qty, cost, plant, items(name, unit)').eq('type', 'out')
          .gte('created_at', startTs).lt('created_at', endTs).order('id')),
      ]);
      if (!live) return;
      const err = d.error || v.error || o.error;
      if (err) { say('Could not load the dashboard: ' + err.message + (/does not exist|schema cache/.test(err.message) ? '. Run supabase/update-4-indent-gatepass.sql in Supabase.' : ''), true); setData({ days: [], value: [], outs: [] }); return; }
      setData({ days: d.data, value: v.data, outs: o.data });
    })();
    return () => { live = false; };
  }, [from, to, version, say]);

  const view = useMemo(() => {
    if (!data) return null;
    const byDay = Object.fromEntries(data.days.map((r) => [r.day, r]));
    const valByDay = Object.fromEntries(data.value.map((r) => [String(r.day).slice(0, 10), Number(r.value)]));
    const dates = [];
    for (let d = from; d <= to && dates.length < 400; d = addDays(d, 1)) dates.push(d);
    const inS = dates.map((day) => ({ day, value: Number(byDay[day]?.in_value || 0) }));
    const outS = dates.map((day) => ({ day, value: Number(byDay[day]?.out_value || 0) }));
    const valS = dates.map((day) => ({ day, value: valByDay[day] || 0 }));

    const items = {};
    const plants = Object.fromEntries(PLANTS.map((p) => [p, { name: p, qty: 0, value: 0, n: 0 }]));
    for (const m of data.outs) {
      const it = (items[m.code] ||= { code: m.code, name: m.items?.name || m.code, unit: m.items?.unit || '', qty: 0, value: 0, n: 0 });
      it.qty += Number(m.qty); it.value += Number(m.qty) * Number(m.cost || 0); it.n += 1;
      const key = m.plant || 'Not given';
      const p = (plants[key] ||= { name: key, qty: 0, value: 0, n: 0 });
      p.qty += Number(m.qty); p.value += Number(m.qty) * Number(m.cost || 0); p.n += 1;
    }
    const moving = Object.values(items).sort((a, b) => b.qty - a.qty || b.n - a.n).slice(0, 5);
    const plantList = Object.values(plants).filter((p) => p.n || PLANTS.includes(p.name)).sort((a, b) => b.value - a.value || b.n - a.n);

    return {
      inS, outS, valS, moving, plantList,
      inTotal: inS.reduce((s, x) => s + x.value, 0),
      outTotal: outS.reduce((s, x) => s + x.value, 0),
      valueEnd: valS.length ? valS[valS.length - 1].value : 0,
    };
  }, [data, from, to]);

  const low = stock.filter(isLow).length;
  const critReady = !stock.length || 'critical' in stock[0];
  const critical = stock.filter((i) => i.critical);
  const critLow = critical.filter(isLow).length;
  const critIn = critical.filter((i) => Number(i.balance) > 0).length;
  const errors = indents.filter((i) => i.status === 'error').length;
  const pending = indents.filter((i) => i.status === 'pending').length;
  const rangeText = from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;
  const topPlant = view?.plantList.find((p) => p.n);
  const movMax = Math.max(1, ...(view?.moving || []).map((m) => m.qty));
  const plantMax = Math.max(1, ...(view?.plantList || []).map((p) => p.value));

  return (
    <section className="band dash">
      <div className="wrap">
        <div className="head">
          <h2>Dashboard</h2>
          <DateRange from={from} to={to} firstDay={firstDay} onChange={setRange} />
        </div>

        <div className={'figs six' + (critReady ? ' seven' : '')}>
          <div><span>Stock IN value</span><b className="fin">{view ? rs(view.inTotal) : '…'}</b></div>
          <div><span>Stock OUT value</span><b className="fout">{view ? rs(view.outTotal) : '…'}</b></div>
          <div><span>Stock value in store{to !== ymd(new Date()) ? ` (${dayLabel(to)})` : ''}</span><b>{view ? rs(view.valueEnd) : '…'}</b></div>
          <button type="button" className="fig" onClick={onLow}><span>Low-stock products</span><b className={low ? 'low' : ''}>{fmt(low)}</b>{critReady && <small className={critLow ? 'crit' : ''}>{fmt(critLow)} critical item{critLow === 1 ? '' : 's'} low</small>}<em>View list →</em></button>
          {critReady && <button type="button" className="fig critfig" onClick={onCritical}><span>Critical products in store</span><b>{fmt(critIn)}<small> / {fmt(critical.length)}</small></b><small className={critLow ? 'crit' : ''}>{critical.length ? `${fmt(critLow)} low stock · ${fmt(critical.length - critIn)} out of stock` : 'None marked yet'}</small><em>View list →</em></button>}
          <button type="button" className="fig" onClick={() => onIndents('error')}><span>Error indents</span><b className={errors ? 'low' : ''}>{fmt(errors)}</b><em>View →</em></button>
          <button type="button" className="fig" onClick={() => onIndents('pending')}><span>Pending indents</span><b>{fmt(pending)}</b><em>View →</em></button>
        </div>

        <div className="duo">
          <div className="panel">
            <h3>Most moving stock</h3>
            <p className="note">By quantity issued, {rangeText}</p>
            {!view ? <div className="empty">Loading…</div> : !view.moving.length ? <div className="empty">No stock went out in this range.</div> : (
              <ol className="rank">
                {view.moving.map((m) => (
                  <li key={m.code}>
                    <button type="button" className="rankbtn" onClick={() => onProduct?.(m.code)} title={'Open ' + m.name}>
                      <div className="rt"><b>{m.name}</b><span>{fmt(m.qty)} {m.unit} · {m.n} issue{m.n > 1 ? 's' : ''}</span></div>
                      <div className="track"><div className="fill out" style={{ width: `${(m.qty / movMax) * 100}%` }} /></div>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div className="panel">
            <h3>Most stock out plant{topPlant ? <span className="count">{topPlant.name}</span> : null}</h3>
            <p className="note">By value issued, {rangeText}</p>
            {!view ? <div className="empty">Loading…</div> : (
              <ol className="rank">
                {view.plantList.map((p) => (
                  <li key={p.name}>
                    {p.name === 'Not given' ? (
                      <div className="rankbtn static">
                        <div className="rt"><b>{p.name}</b><span>{rs(p.value)} · {p.n} issue{p.n === 1 ? '' : 's'}</span></div>
                        <div className="track"><div className="fill ink" style={{ width: `${(p.value / plantMax) * 100}%` }} /></div>
                      </div>
                    ) : (
                      <button type="button" className="rankbtn" onClick={() => onPlant?.(p.name, [from, to])} title={'Open ' + p.name}>
                        <div className="rt"><b>{p.name}</b><span>{rs(p.value)} · {p.n} issue{p.n === 1 ? '' : 's'}</span></div>
                        <div className="track"><div className="fill ink" style={{ width: `${(p.value / plantMax) * 100}%` }} /></div>
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>

        {view && (
          <>
            <div className="panel">
              <h3>Stock IN value by date</h3>
              <BarChart data={view.inS} tone="in" label="Stock IN value by date" />
            </div>
            <div className="panel">
              <h3>Stock OUT value by date</h3>
              <BarChart data={view.outS} tone="out" label="Stock OUT value by date" />
            </div>
            <div className="panel">
              <h3>Stock value in store by date</h3>
              <BarChart data={view.valS} tone="ink" label="Stock value in store by date" showTotal={false} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
