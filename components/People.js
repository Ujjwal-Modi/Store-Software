'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fetchAll } from '@/lib/fetchAll';
import { fmt, rs, when, longDate, ymd, addDays, downloadCsv } from '@/lib/format';
import BarChart from './BarChart';
import DateRange from './DateRange';

// People register: everyone stock is issued to, with their designation
export default function People({ people, loaded, ready, isAdmin, openId, setOpenId, onGatePass, say }) {
  const [q, setQ] = useState('');
  const [desig, setDesig] = useState('');

  const designations = useMemo(() => {
    const m = new Map();
    for (const p of people) {
      const d = p.designation || '';
      m.set(d, (m.get(d) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => (a[0] === '') - (b[0] === '') || a[0].localeCompare(b[0]));
  }, [people]);

  const ql = q.trim().toLowerCase();
  const list = people.filter((p) => {
    if (ql && ![p.name, p.designation, p.note].some((x) => (x || '').toLowerCase().includes(ql))) return false;
    if (desig === '-') return !p.designation;
    if (desig && p.designation !== desig) return false;
    return true;
  });

  const current = openId ? people.find((p) => p.id === openId) : null;

  function exportCsv() {
    downloadCsv(`people-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Name', 'Designation', 'Stock OUT entries', 'Value issued', 'Returns', 'Value returned', 'Last stock OUT', 'Note'],
      ...list.map((p) => [p.name, p.designation, p.out_entries, p.out_value, p.return_entries, p.returned_value, p.last_out_at ? when(p.last_out_at) : '', p.note]),
    ]);
  }

  if (!ready) {
    return (
      <section className="band"><div className="wrap">
        <div className="updnote">Database update needed for the people register: run <code>supabase/update-12-people.sql</code> in Supabase → SQL Editor, then reload this page.</div>
      </div></section>
    );
  }

  return (
    <section className="band">
      <div className="wrap">
        <div className="head">
          <h2>People <span className="count">{fmt(list.length)} of {fmt(people.length)}</span></h2>
          <button type="button" onClick={exportCsv} disabled={!list.length}>Download CSV</button>
        </div>
        <div className="filters pfilters">
          <input type="search" placeholder="Search name or designation" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Filter by designation" value={desig} onChange={(e) => setDesig(e.target.value)}>
            <option value="">All designations</option>
            {designations.map(([d, n]) => <option key={d || '-'} value={d || '-'}>{d || 'No designation'} ({fmt(n)})</option>)}
          </select>
        </div>

        {current && <Details key={current.id} p={current} isAdmin={isAdmin} onClose={() => setOpenId(null)} onGatePass={onGatePass} say={say} />}

        {!loaded ? <div className="empty">Loading people…</div>
          : !people.length ? <div className="empty">No people yet. A person is added automatically the first time their name is entered as <b>Issued to</b> on a Stock OUT.</div>
          : !list.length ? <div className="empty">No people match these filters.</div>
          : (
            <div className="scroll">
              <table className="stack">
                <thead><tr><th>Name</th><th>Designation</th><th className="num">Stock OUT</th><th className="num">Value issued</th><th className="num">Value returned</th><th>Last stock OUT</th></tr></thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className={'click' + (openId === p.id ? ' sel' : '')} tabIndex={0}
                      onClick={() => { setOpenId(p.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                      onKeyDown={(e) => e.key === 'Enter' && setOpenId(p.id)}>
                      <td data-l="Name"><b>{p.name}</b>{p.note && <div className="note">{p.note}</div>}</td>
                      <td data-l="Designation">{p.designation || <span className="note">—</span>}</td>
                      <td data-l="Stock OUT" className="num">{fmt(p.out_entries)}</td>
                      <td data-l="Value issued" className="num">{rs(p.out_value)}</td>
                      <td data-l="Value returned" className="num">{rs(p.returned_value)}</td>
                      <td data-l="Last stock OUT" style={{ whiteSpace: 'nowrap' }}>{p.last_out_at ? when(p.last_out_at) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
    </section>
  );
}

const gpOf = (m) => {
  const g = Array.isArray(m.gate_pass_items) ? m.gate_pass_items[0] : m.gate_pass_items;
  return g ? { id: g.gate_pass_id, no: g.gate_passes?.gp_no } : null;
};
const value = (m) => Number(m.qty) * Number(m.cost || 0);

function Details({ p, isAdmin, onClose, onGatePass, say }) {
  const [moves, setMoves] = useState(null);
  const [backNo, setBackNo] = useState({}); // gate pass numbers for goods received back
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState(null); // [from, to]; empty = first entry to today
  const [lf, setLf] = useState('');

  useEffect(() => {
    let live = true;
    (async () => {
      const r = await fetchAll(() => supabase.from('movements')
        .select('id, code, type, qty, cost, party, designation, plant, place, note, created_at, gate_pass_id, items(name, unit), profiles(full_name), gate_pass_items(gate_pass_id, gate_passes(gp_no))')
        .eq('person_id', p.id).order('created_at', { ascending: false }).order('id', { ascending: false }));
      if (!live) return;
      if (r.error) { say('Could not load this person’s entries: ' + r.error.message, true); setMoves([]); return; }
      const ids = [...new Set(r.data.map((m) => m.gate_pass_id).filter(Boolean))];
      if (ids.length) {
        const g = await supabase.from('gate_passes').select('id, gp_no').in('id', ids);
        if (live && !g.error) setBackNo(Object.fromEntries(g.data.map((x) => [x.id, x.gp_no])));
      }
      if (live) setMoves(r.data);
    })();
    return () => { live = false; };
  }, [p.id, p.out_entries, p.return_entries, p.name, say]);

  const today = ymd(new Date());
  const firstDay = moves?.length ? ymd(moves[moves.length - 1].created_at) : null;
  const [from, to] = range || [firstDay || addDays(today, -29), today];

  // Value issued and returned, by date
  const charts = useMemo(() => {
    if (!moves) return null;
    const out = {};
    const back = {};
    for (const m of moves) {
      const d = ymd(m.created_at);
      if (d < from || d > to) continue;
      const t = m.type === 'out' ? out : back;
      t[d] = (t[d] || 0) + value(m);
    }
    const days = [];
    for (let d = from; d <= to && days.length < 400; d = addDays(d, 1)) days.push(d);
    return {
      out: days.map((day) => ({ day, value: out[day] || 0 })),
      back: days.map((day) => ({ day, value: back[day] || 0 })),
    };
  }, [moves, from, to]);

  const shown = (moves || []).filter((m) => !lf || m.type === lf);
  const set = (k) => (e) => setEdit((x) => ({ ...x, [k]: e.target.value }));

  async function save(e) {
    e.preventDefault();
    if (!edit.name.trim()) return say('Name can’t be empty.', true);
    setBusy(true);
    const { data, error } = await supabase.from('people')
      .update({ name: edit.name, designation: edit.designation, note: edit.note }).eq('id', p.id).select('id');
    setBusy(false);
    if (error) return say(error.code === '23505' ? 'Another person already has that name.' : 'Could not update: ' + error.message, true);
    if (!data?.length) return say('Could not update: only admins can change a person’s details.', true);
    say('Person details updated');
    setEdit(null);
  }

  function exportCsv() {
    downloadCsv(`person-${p.name.replace(/[^\w]+/g, '-')}.csv`, [
      ['Name', p.name], ['Designation', p.designation || ''], ['Note', p.note || ''], [],
      ['Date time', 'Type', 'Item', 'Barcode', 'Qty', 'Unit', 'Rate', 'Value', 'Designation then', 'Plant', 'Place', 'Gate pass no.', 'Remarks', 'Entered by'],
      ...(moves || []).map((m) => [when(m.created_at), m.type === 'out' ? 'OUT' : 'RETURNED', m.items?.name, m.code, m.qty, m.items?.unit, m.cost, value(m),
        m.type === 'out' ? m.designation : '', m.plant, m.place, m.type === 'out' ? gpOf(m)?.no : backNo[m.gate_pass_id], m.note, m.profiles?.full_name]),
    ]);
  }

  return (
    <div className="details">
      <div className="details-top">
        <div>
          <div className="k">Person details</div>
          <h2>{p.name}</h2>
          <div className="code">{p.designation || 'No designation'} · Added {longDate(p.created_at)}{p.created_by_name ? ' by ' + p.created_by_name : ''}</div>
        </div>
        <button type="button" className="sm" onClick={onClose} aria-label="Close details">✕ Close</button>
      </div>

      {edit ? (
        <form onSubmit={save} noValidate>
          <div className="grid">
            <div className="f"><label htmlFor="p_name">Name</label><input id="p_name" value={edit.name} onChange={set('name')} /></div>
            <div className="f"><label htmlFor="p_desig">Designation</label><input id="p_desig" value={edit.designation} onChange={set('designation')} /></div>
            <div className="f full"><label htmlFor="p_note">Note</label><input id="p_note" placeholder="e.g. employee code, department, phone" value={edit.note} onChange={set('note')} /></div>
          </div>
          <p className="note">A new name shows on all of this person&apos;s stock OUT entries. Old entries keep the designation they were saved with.</p>
          <div className="acts">
            <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
            <button type="button" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <dl className="facts">
            <div><dt>Designation</dt><dd className="txt">{p.designation || '—'}</dd></div>
            <div><dt>Stock OUT entries</dt><dd>{fmt(p.out_entries)}</dd></div>
            <div><dt>Value issued</dt><dd>{rs(p.out_value)}</dd></div>
            <div><dt>Returned entries</dt><dd>{fmt(p.return_entries)}</dd></div>
            <div><dt>Value returned</dt><dd>{rs(p.returned_value)}</dd></div>
            <div><dt>Last stock OUT</dt><dd className="txt">{p.last_out_at ? when(p.last_out_at) : '—'}</dd></div>
          </dl>
          {p.note && <p className="note">Note: {p.note}</p>}
          <div className="acts">
            {isAdmin && <button type="button" className="primary" onClick={() => setEdit({ name: p.name, designation: p.designation || '', note: p.note || '' })}>Edit details</button>}
            <button type="button" onClick={exportCsv} disabled={!moves}>Download details (CSV)</button>
          </div>
        </>
      )}

      {moves && moves.length > 0 && charts && (
        <>
          <div className="head" style={{ marginTop: 28 }}>
            <h3 className="sub" style={{ margin: 0 }}>Stock issued and returned by date</h3>
            <DateRange from={from} to={to} firstDay={firstDay} onChange={setRange} />
          </div>
          <div className="panel">
            <h3>Stock OUT value by date</h3>
            <BarChart data={charts.out} tone="out" label={`Stock OUT value by date for ${p.name}`} />
          </div>
          <div className="panel">
            <h3>Stock returned value by date</h3>
            <BarChart data={charts.back} tone="in" label={`Stock returned value by date for ${p.name}`} />
          </div>
        </>
      )}

      <div className="head" style={{ marginTop: 28 }}>
        <h3 className="sub" style={{ margin: 0 }}>Stock IN / OUT log</h3>
        <select aria-label="Filter entries" value={lf} onChange={(e) => setLf(e.target.value)}>
          <option value="">All entries</option><option value="out">Stock OUT only</option><option value="in">Returned only</option>
        </select>
      </div>
      {moves === null ? <div className="empty">Loading…</div> : !shown.length ? <div className="empty">No entries yet.</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>When</th><th>Type</th><th>Item</th><th className="num">Qty</th><th className="num">Value</th><th>Plant / Place</th><th>Gate pass</th><th>By</th></tr></thead>
            <tbody>
              {shown.map((m) => {
                const gp = m.type === 'out' ? gpOf(m) : m.gate_pass_id ? { id: m.gate_pass_id, no: backNo[m.gate_pass_id] } : null;
                return (
                  <tr key={m.id}>
                    <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                    <td data-l="Type"><span className={'pill ' + (m.type === 'out' ? 'pout' : 'pin')}>{m.type === 'out' ? 'OUT' : 'RETURNED'}</span></td>
                    <td data-l="Item">{m.items?.name || m.code}{m.type === 'out' && m.designation && m.designation !== p.designation && <div className="note">As {m.designation}</div>}{m.note && <div className="note">{m.note}</div>}</td>
                    <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                    <td data-l="Value" className="num">{m.cost != null ? rs(value(m)) : ''}</td>
                    <td data-l="Plant / Place">{m.plant}{m.place && <div className="note">{m.place}</div>}</td>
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
