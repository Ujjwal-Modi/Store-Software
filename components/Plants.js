'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fetchAll } from '@/lib/fetchAll';
import { PLANTS, fmt, rs, when, longDate, ymd, addDays, downloadCsv } from '@/lib/format';
import BarChart from './BarChart';
import DateRange from './DateRange';

// Plants: stock issued to each plant and returned from it, with place and person filters
export default function Plants({ plants, places, people, loaded, ready, openName, setOpenName, initialRange = null, onGatePass, say }) {
  const [q, setQ] = useState('');

  // Every plant in the plant list, plus any other plant name found in old entries
  const all = useMemo(() => {
    const m = new Map(PLANTS.map((p) => [p, { plant: p, out_entries: 0, out_value: 0, return_entries: 0, returned_value: 0, places: 0, people: 0, last_out_at: null }]));
    for (const r of plants) m.set(r.plant, r);
    return [...m.values()].sort((a, b) => Number(b.out_value) - Number(a.out_value) || a.plant.localeCompare(b.plant));
  }, [plants]);

  const ql = q.trim().toLowerCase();
  const list = all.filter((p) => !ql || p.plant.toLowerCase().includes(ql)
    || places.some((x) => (x.plants || []).includes(p.plant) && x.name.toLowerCase().includes(ql)));
  const current = openName ? all.find((p) => p.plant === openName) || { plant: openName } : null;

  function exportCsv() {
    downloadCsv(`plants-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Plant', 'Stock OUT entries', 'Value issued', 'Returned entries', 'Value returned', 'Places', 'People', 'Last stock OUT'],
      ...list.map((p) => [p.plant, p.out_entries, p.out_value, p.return_entries, p.returned_value, p.places, p.people, p.last_out_at ? when(p.last_out_at) : '']),
    ]);
  }

  if (!ready) {
    return (
      <section className="band"><div className="wrap">
        <div className="updnote">Database update needed for the Plants screen: run <code>supabase/update-14-places.sql</code> in Supabase → SQL Editor, then reload this page.</div>
      </div></section>
    );
  }

  return (
    <section className="band">
      <div className="wrap">
        <div className="head">
          <h2>Plants <span className="count">{fmt(list.length)} of {fmt(all.length)}</span></h2>
          <button type="button" onClick={exportCsv} disabled={!list.length}>Download CSV</button>
        </div>
        <div className="filters pfilters">
          <input type="search" placeholder="Search plant or place" aria-label="Search plants" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>

        {current && <Details key={current.plant} p={current} people={people} initialRange={initialRange} onClose={() => setOpenName(null)} onGatePass={onGatePass} say={say} />}

        {!loaded ? <div className="empty">Loading plants…</div>
          : !list.length ? <div className="empty">No plants match.</div>
          : (
            <div className="scroll">
              <table className="stack">
                <thead><tr><th>Plant</th><th className="num">Stock OUT</th><th className="num">Value issued</th><th className="num">Returned</th><th className="num">Value returned</th><th className="num">Places</th><th className="num">People</th><th>Last stock OUT</th></tr></thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.plant} className={'click' + (openName === p.plant ? ' sel' : '')} tabIndex={0}
                      onClick={() => { setOpenName(p.plant); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                      onKeyDown={(e) => e.key === 'Enter' && setOpenName(p.plant)}>
                      <td data-l="Plant"><b>{p.plant}</b></td>
                      <td data-l="Stock OUT" className="num">{fmt(p.out_entries)}</td>
                      <td data-l="Value issued" className="num">{rs(p.out_value)}</td>
                      <td data-l="Returned" className="num">{fmt(p.return_entries)}</td>
                      <td data-l="Value returned" className="num">{rs(p.returned_value)}</td>
                      <td data-l="Places" className="num">{fmt(p.places)}</td>
                      <td data-l="People" className="num">{fmt(p.people)}</td>
                      <td data-l="Last stock OUT" style={{ whiteSpace: 'nowrap' }}>{p.last_out_at ? when(p.last_out_at) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <p className="note">Stock OUT is everything issued to the plant. Returned is stock received back on a gate pass from that plant.</p>
      </div>
    </section>
  );
}

const gpOf = (m) => {
  const g = Array.isArray(m.gate_pass_items) ? m.gate_pass_items[0] : m.gate_pass_items;
  return g ? { id: g.gate_pass_id, no: g.gate_passes?.gp_no } : null;
};
const value = (m) => Number(m.qty) * Number(m.cost || 0);
const NONE = '-';

function Details({ p, people, initialRange, onClose, onGatePass, say }) {
  const [moves, setMoves] = useState(null);
  const [backNo, setBackNo] = useState({}); // gate pass numbers for goods received back
  const [range, setRange] = useState(initialRange); // [from, to]; empty = first entry to today
  const [type, setType] = useState('');
  const [place, setPlace] = useState('');
  const [person, setPerson] = useState('');
  const [item, setItem] = useState('');

  useEffect(() => {
    let live = true;
    (async () => {
      const r = await fetchAll(() => supabase.from('movements')
        .select('id, code, type, qty, cost, party, designation, plant, place, person_id, note, created_at, gate_pass_id, items(name, unit), profiles(full_name), gate_pass_items(gate_pass_id, gate_passes(gp_no))')
        .eq('plant', p.plant).order('created_at', { ascending: false }).order('id', { ascending: false }));
      if (!live) return;
      if (r.error) { say('Could not load this plant’s entries: ' + r.error.message, true); setMoves([]); return; }
      const ids = [...new Set(r.data.map((m) => m.gate_pass_id).filter(Boolean))];
      if (ids.length) {
        const g = await supabase.from('gate_passes').select('id, gp_no').in('id', ids);
        if (live && !g.error) setBackNo(Object.fromEntries(g.data.map((x) => [x.id, x.gp_no])));
      }
      if (live) setMoves(r.data);
    })();
    return () => { live = false; };
  }, [p.plant, p.out_entries, p.return_entries, say]);

  // Person name for an entry (returns carry the person, not the "Issued to" text)
  const names = useMemo(() => Object.fromEntries(people.map((x) => [x.id, x.name])), [people]);
  const whoOf = (m) => (m.person_id && names[m.person_id]) || (m.type === 'out' ? m.party : '') || '';

  const today = ymd(new Date());
  const firstDay = moves?.length ? ymd(moves[moves.length - 1].created_at) : null;
  const [from, to] = range || [firstDay || addDays(today, -29), today];

  // Filter choices, from this plant's entries
  const choices = useMemo(() => {
    const pl = new Map(); const pe = new Map(); const it = new Map();
    for (const m of moves || []) {
      const k = m.place || NONE; pl.set(k, (pl.get(k) || 0) + 1);
      const w = whoOf(m) || NONE; pe.set(w, (pe.get(w) || 0) + 1);
      it.set(m.code, m.items?.name || m.code);
    }
    const sort = (mp) => [...mp.entries()].sort((a, b) => (a[0] === NONE) - (b[0] === NONE) || a[0].localeCompare(b[0], 'en', { numeric: true }));
    return { places: sort(pl), people: sort(pe), items: [...it.entries()].sort((a, b) => a[1].localeCompare(b[1])) };
  }, [moves, names]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => (moves || []).filter((m) => {
    const d = ymd(m.created_at);
    if (d < from || d > to) return false;
    if (type && m.type !== type) return false;
    if (place && (m.place || NONE) !== place) return false;
    if (person && (whoOf(m) || NONE) !== person) return false;
    if (item && m.code !== item) return false;
    return true;
  }), [moves, from, to, type, place, person, item, names]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = useMemo(() => {
    const t = { out: 0, outV: 0, back: 0, backV: 0, places: new Set(), people: new Set(), items: new Set() };
    for (const m of shown) {
      if (m.type === 'out') { t.out += 1; t.outV += value(m); } else { t.back += 1; t.backV += value(m); }
      if (m.place) t.places.add(m.place);
      if (whoOf(m)) t.people.add(whoOf(m));
      t.items.add(m.code);
    }
    return t;
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // Breakdown by place, by person and by product (for the filtered entries)
  const breakdown = useMemo(() => {
    const by = (keyOf) => {
      const mp = new Map();
      for (const m of shown) {
        const k = keyOf(m) || NONE;
        const r = mp.get(k) || { key: k, out: 0, outV: 0, back: 0, backV: 0, qtyOut: 0, unit: m.items?.unit || '', name: m.items?.name || m.code };
        if (m.type === 'out') { r.out += 1; r.outV += value(m); r.qtyOut += Number(m.qty); } else { r.back += 1; r.backV += value(m); }
        mp.set(k, r);
      }
      return [...mp.values()].sort((a, b) => b.outV - a.outV || b.out - a.out);
    };
    return { places: by((m) => m.place), people: by(whoOf), items: by((m) => m.code) };
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const charts = useMemo(() => {
    const out = {}; const back = {};
    for (const m of shown) {
      const d = ymd(m.created_at);
      const t = m.type === 'out' ? out : back;
      t[d] = (t[d] || 0) + value(m);
    }
    const days = [];
    for (let d = from; d <= to && days.length < 400; d = addDays(d, 1)) days.push(d);
    return { out: days.map((day) => ({ day, value: out[day] || 0 })), back: days.map((day) => ({ day, value: back[day] || 0 })) };
  }, [shown, from, to]);

  const filtered = !!(type || place || person || item || range);
  function clearFilters() { setType(''); setPlace(''); setPerson(''); setItem(''); setRange(null); }

  function exportCsv() {
    const label = (v) => (v === NONE ? 'Not given' : v);
    downloadCsv(`plant-${p.plant.replace(/[^\w]+/g, '-')}.csv`, [
      ['Plant', p.plant], ['From', from], ['To', to],
      ['Place', place ? label(place) : 'All'], ['Person', person ? label(person) : 'All'], ['Product', item ? choices.items.find((x) => x[0] === item)?.[1] : 'All'], [],
      ['Date time', 'Type', 'Item', 'Barcode', 'Qty', 'Unit', 'Rate', 'Value', 'Person', 'Designation', 'Place', 'Gate pass no.', 'Remarks', 'Entered by'],
      ...shown.map((m) => [when(m.created_at), m.type === 'out' ? 'OUT' : 'RETURNED', m.items?.name, m.code, m.qty, m.items?.unit, m.cost, value(m),
        whoOf(m), m.type === 'out' ? m.designation : '', m.place, m.type === 'out' ? gpOf(m)?.no : backNo[m.gate_pass_id], m.note, m.profiles?.full_name]),
    ]);
  }

  const pick = (setter, v) => { setter((cur) => (cur === v ? '' : v)); };

  return (
    <div className="details">
      <div className="details-top">
        <div>
          <div className="k">Plant details</div>
          <h2>{p.plant}</h2>
          <div className="code">{p.last_out_at ? 'Last stock OUT ' + longDate(p.last_out_at) : 'No stock OUT yet'}</div>
        </div>
        <button type="button" className="sm" onClick={onClose} aria-label="Close details">✕ Close</button>
      </div>

      <div className="filters plfilters">
        <select aria-label="Filter by place" value={place} onChange={(e) => setPlace(e.target.value)}>
          <option value="">All places</option>
          {choices.places.map(([k, n]) => <option key={k} value={k}>{k === NONE ? 'Place not given' : k} ({fmt(n)})</option>)}
        </select>
        <select aria-label="Filter by person" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">All people</option>
          {choices.people.map(([k, n]) => <option key={k} value={k}>{k === NONE ? 'Person not given' : k} ({fmt(n)})</option>)}
        </select>
        <select aria-label="Filter by product" value={item} onChange={(e) => setItem(e.target.value)}>
          <option value="">All products</option>
          {choices.items.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
        <select aria-label="Filter by entry type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Stock OUT and returned</option><option value="out">Stock OUT only</option><option value="in">Returned only</option>
        </select>
      </div>
      <div className="head" style={{ marginTop: 4 }}>
        <DateRange from={from} to={to} firstDay={firstDay} onChange={setRange} />
        {filtered && <button type="button" className="sm" onClick={clearFilters}>Clear filters</button>}
      </div>

      <dl className="facts">
        <div><dt>Stock OUT entries</dt><dd>{fmt(totals.out)}</dd></div>
        <div><dt>Value issued</dt><dd>{rs(totals.outV)}</dd></div>
        <div><dt>Returned entries</dt><dd>{fmt(totals.back)}</dd></div>
        <div><dt>Value returned</dt><dd>{rs(totals.backV)}</dd></div>
        <div><dt>Net value issued</dt><dd>{rs(totals.outV - totals.backV)}</dd></div>
        <div><dt>Places · People · Products</dt><dd>{fmt(totals.places.size)} · {fmt(totals.people.size)} · {fmt(totals.items.size)}</dd></div>
      </dl>
      <div className="acts">
        <button type="button" onClick={exportCsv} disabled={!moves}>Download details (CSV)</button>
      </div>

      {moves && moves.length > 0 && (
        <>
          <div className="panel" style={{ marginTop: 20 }}>
            <h3>Stock OUT value by date</h3>
            <BarChart data={charts.out} tone="out" label={`Stock OUT value by date for ${p.plant}`} />
          </div>
          <div className="panel">
            <h3>Stock returned value by date</h3>
            <BarChart data={charts.back} tone="in" label={`Stock returned value by date for ${p.plant}`} />
          </div>

          <div className="plgrid">
            <Breakdown title="By place" rows={breakdown.places} none="Place not given" sel={place} onPick={(k) => pick(setPlace, k)} />
            <Breakdown title="By person" rows={breakdown.people} none="Person not given" sel={person} onPick={(k) => pick(setPerson, k)} />
          </div>
          <Breakdown title="By product" rows={breakdown.items} none="" sel={item} onPick={(k) => pick(setItem, k)} product />
        </>
      )}

      <div className="head" style={{ marginTop: 28 }}>
        <h3 className="sub" style={{ margin: 0 }}>Stock OUT / returned log <span className="count">{fmt(shown.length)}</span></h3>
      </div>
      {moves === null ? <div className="empty">Loading…</div> : !shown.length ? <div className="empty">{moves.length ? 'No entries match these filters.' : 'No entries for this plant yet.'}</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>When</th><th>Type</th><th>Item</th><th className="num">Qty</th><th className="num">Value</th><th>Person</th><th>Place</th><th>Gate pass</th><th>By</th></tr></thead>
            <tbody>
              {shown.map((m) => {
                const gp = m.type === 'out' ? gpOf(m) : m.gate_pass_id ? { id: m.gate_pass_id, no: backNo[m.gate_pass_id] } : null;
                return (
                  <tr key={m.id}>
                    <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                    <td data-l="Type"><span className={'pill ' + (m.type === 'out' ? 'pout' : 'pin')}>{m.type === 'out' ? 'OUT' : 'RETURNED'}</span></td>
                    <td data-l="Item">{m.items?.name || m.code}{m.note && <div className="note">{m.note}</div>}</td>
                    <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                    <td data-l="Value" className="num">{m.cost != null ? rs(value(m)) : ''}</td>
                    <td data-l="Person">{whoOf(m)}{m.type === 'out' && m.designation && <div className="note">{m.designation}</div>}</td>
                    <td data-l="Place">{m.place}</td>
                    <td data-l="Gate pass">{gp && <button type="button" className="linkbtn" onClick={() => onGatePass(gp.id)} title="Open this gate pass">{gp.no || 'Gate pass'} ↗</button>}</td>
                    <td data-l="By">{m.profiles?.full_name}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Click a row to filter by it; click again to clear
function Breakdown({ title, rows, none, sel, onPick, product = false }) {
  if (!rows.length) return null;
  return (
    <div className="panel">
      <h3>{title}</h3>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>{product ? 'Product' : title.replace('By ', '').replace(/^./, (c) => c.toUpperCase())}</th>{product && <th className="num">Qty out</th>}<th className="num">OUT</th><th className="num">Value issued</th><th className="num">Value returned</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={'click' + (sel === r.key ? ' sel' : '')} tabIndex={0} title={sel === r.key ? 'Click to clear this filter' : 'Click to filter by this'}
                onClick={() => onPick(r.key)} onKeyDown={(e) => e.key === 'Enter' && onPick(r.key)}>
                <td data-l={product ? 'Product' : title}><b>{product ? r.name : r.key === '-' ? none : r.key}</b></td>
                {product && <td data-l="Qty out" className="num">{fmt(r.qtyOut)} {r.unit}</td>}
                <td data-l="OUT" className="num">{fmt(r.out)}</td>
                <td data-l="Value issued" className="num">{rs(r.outV)}</td>
                <td data-l="Value returned" className="num">{rs(r.backV)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
