'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { PLANTS, fmt, rs, ymd, addDays, dayLabel } from '@/lib/format';
import BarChart from './BarChart';

const isLow = (i) => Number(i.min_stock) > 0 && Number(i.balance) <= Number(i.min_stock);

const PRESETS = [
  ['today', 'Today'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['month', 'This month'],
];

function presetRange(p) {
  const today = ymd(new Date());
  if (p === 'today') return [today, today];
  if (p === 'month') return [today.slice(0, 8) + '01', today];
  return [addDays(today, -(Number(p) - 1)), today];
}

export default function Dashboard({ stock, indents, version, onLow, onIndents, say }) {
  const [preset, setPreset] = useState('7');
  const [[from, to], setRange] = useState(() => presetRange('7'));
  const [data, setData] = useState(null);

  function choose(p) { setPreset(p); setRange(presetRange(p)); }
  function setFrom(v) { if (!v) return; setPreset(''); setRange(([, t]) => [v, v > t ? v : t]); }
  function setTo(v) { if (!v) return; setPreset(''); setRange(([f]) => [v < f ? v : f, v]); }

  useEffect(() => {
    let live = true;
    (async () => {
      const startTs = new Date(from + 'T00:00:00').toISOString();
      const endTs = new Date(addDays(to, 1) + 'T00:00:00').toISOString();
      const [d, v, o] = await Promise.all([
        supabase.from('daily_summary').select('*').gte('day', from).lte('day', to),
        supabase.rpc('stock_value_series', { d_from: from, d_to: to }),
        supabase.from('movements').select('code, qty, cost, plant, items(name, unit)').eq('type', 'out')
          .gte('created_at', startTs).lt('created_at', endTs).range(0, 49999),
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
          <h2>Dashboard <span className="count">{rangeText}</span></h2>
          <div className="tools dates">
            <div className="presets" role="group" aria-label="Quick date range">
              {PRESETS.map(([k, l]) => <button key={k} type="button" className={'sm' + (preset === k ? ' on' : '')} aria-pressed={preset === k} onClick={() => choose(k)}>{l}</button>)}
            </div>
            <label className="dt">From <input type="date" value={from} max={ymd(new Date())} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="dt">To <input type="date" value={to} max={ymd(new Date())} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
        </div>

        <div className="figs six">
          <div><span>Stock IN value</span><b className="fin">{view ? rs(view.inTotal) : '…'}</b></div>
          <div><span>Stock OUT value</span><b className="fout">{view ? rs(view.outTotal) : '…'}</b></div>
          <div><span>Stock value in store{to !== ymd(new Date()) ? ` (${dayLabel(to)})` : ''}</span><b>{view ? rs(view.valueEnd) : '…'}</b></div>
          <button type="button" className="fig" onClick={onLow}><span>Low-stock products</span><b className={low ? 'low' : ''}>{fmt(low)}</b><em>View list →</em></button>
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
                    <div className="rt"><b>{m.name}</b><span>{fmt(m.qty)} {m.unit} · {m.n} issue{m.n > 1 ? 's' : ''}</span></div>
                    <div className="track"><div className="fill out" style={{ width: `${(m.qty / movMax) * 100}%` }} /></div>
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
                    <div className="rt"><b>{p.name}</b><span>{rs(p.value)} · {p.n} issue{p.n === 1 ? '' : 's'}</span></div>
                    <div className="track"><div className="fill ink" style={{ width: `${(p.value / plantMax) * 100}%` }} /></div>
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
              <p className="note">Stock on hand at the end of each day, valued at each product&apos;s latest purchase cost per unit.</p>
              <BarChart data={view.valS} tone="ink" label="Stock value in store by date" showTotal={false} />
            </div>
          </>
        )}
        <p className="note">Values use the cost per unit entered at Stock IN. Stock OUT is valued at the product&apos;s last purchase cost. Entries made before cost was recorded count as ₹0.</p>
      </div>
    </section>
  );
}
