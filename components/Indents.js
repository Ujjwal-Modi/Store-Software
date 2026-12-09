'use client';

import { useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { UNITS, fmt, rs, longDate, downloadCsv } from '@/lib/format';
import { requirementPdf } from '@/lib/pdf';

const TABS = [
  ['pending', 'Pending'],
  ['completed', 'Completed'],
  ['error', 'Error indents'],
  ['cancelled', 'Cancelled'],
];

const blank = { text: '', item: null, qty: '', unit: 'pcs', note: '' };

export default function Indents({ stock, indents, loaded, userId, isAdmin, myName, say, tab, setTab }) {
  const [f, setF] = useState(blank);
  const [list, setList] = useState([]); // products waiting to be saved as indents
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(() => new Set());
  const [made, setMade] = useState([]); // indents just created
  const [armed, setArmed] = useState(null);
  const [q, setQ] = useState('');
  const qtyRef = useRef(null);
  const nameRef = useRef(null);

  const pendingByCode = useMemo(() => {
    const m = {};
    for (const i of indents) if (i.status === 'pending' && i.code) (m[i.code] ||= []).push(i.indent_no);
    return m;
  }, [indents]);

  // Registered products matching what is typed
  const t = f.text.trim().toLowerCase();
  const matches = t && !f.item
    ? stock.filter((i) => i.name.toLowerCase().includes(t) || i.code.toLowerCase().includes(t))
      .sort((a, b) => a.name.toLowerCase().indexOf(t) - b.name.toLowerCase().indexOf(t)).slice(0, 8)
    : [];

  function pick(item) {
    setF((p) => ({ ...p, text: item.name, item, unit: item.unit }));
    setOpen(false);
    setTimeout(() => qtyRef.current?.focus(), 0);
  }

  function onNameKey(e) {
    if (!open || !matches.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, matches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(matches[hi]); }
    else if (e.key === 'Escape') setOpen(false);
  }

  function add(e) {
    e.preventDefault();
    setErr('');
    const name = f.text.trim();
    const qty = Number(f.qty);
    if (!name) return setErr('Type the product name.');
    if (!(qty > 0)) return setErr('Enter a quantity greater than zero.');
    // Exact name typed without choosing from the list still counts as that product
    const item = f.item || stock.find((i) => i.name.trim().toLowerCase() === name.toLowerCase()) || null;
    setList((l) => [...l, {
      key: Date.now() + Math.random(), code: item?.code || null, name: item?.name || name,
      unit: item?.unit || f.unit, qty, last_cost: item?.last_cost ?? null, note: f.note.trim(),
    }]);
    setF(blank);
    setTimeout(() => nameRef.current?.focus(), 0);
  }

  async function createAll() {
    if (!list.length) return;
    setBusy(true);
    const { data, error } = await supabase.from('indents').insert(list.map((r) => ({
      code: r.code, product_name: r.name, unit: r.unit, qty: r.qty, last_cost: r.last_cost, note: r.note || null, created_by: userId,
    }))).select('*');
    setBusy(false);
    if (error) return say('Could not create indents: ' + error.message, true);
    data.sort((a, b) => a.id - b.id);
    setList([]);
    setMade(data);
    setTab('pending');
    say(`${data.length} indent${data.length > 1 ? 's' : ''} created: ${data.map((d) => d.indent_no).join(', ')}`);
  }

  async function makePdf(rows) {
    if (!rows.length) return;
    try { await requirementPdf(rows.slice().sort((a, b) => a.id - b.id), myName); }
    catch (e) { say('Could not make the PDF: ' + e.message, true); }
  }

  async function cancel(id) {
    if (armed !== id) {
      setArmed(id);
      setTimeout(() => setArmed((a) => (a === id ? null : a)), 4000);
      return;
    }
    setArmed(null);
    const { error } = await supabase.from('indents').update({ status: 'cancelled' }).eq('id', id).eq('status', 'pending');
    if (error) say('Could not cancel: ' + error.message, true);
    else say('Indent cancelled');
  }

  const counts = useMemo(() => {
    const c = {};
    for (const i of indents) c[i.status] = (c[i.status] || 0) + 1;
    return c;
  }, [indents]);

  const ql = q.trim().toLowerCase();
  const shown = indents.filter((i) => i.status === tab && (!ql || i.product_name.toLowerCase().includes(ql) || i.indent_no.toLowerCase().includes(ql) || (i.code || '').toLowerCase().includes(ql)));
  const selRows = indents.filter((i) => sel.has(i.id) && i.status === 'pending');
  const allOn = tab === 'pending' && shown.length > 0 && shown.every((i) => sel.has(i.id));

  function toggle(id) {
    setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function toggleAll() {
    setSel((s) => { const n = new Set(s); shown.forEach((i) => (allOn ? n.delete(i.id) : n.add(i.id))); return n; });
  }

  function exportCsv() {
    downloadCsv(`indents-${tab}-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Indent no.', 'Date', 'Product', 'Barcode', 'Asked', 'Received', 'Pending', 'Unit', 'Last rate / unit', 'Status', 'Remarks', 'Created by'],
      ...shown.map((i) => [i.indent_no, longDate(i.created_at), i.product_name, i.code, i.qty, i.received_qty, i.pending_qty, i.unit, i.last_cost, i.status, i.note, i.profiles?.full_name]),
    ]);
  }

  return (
    <>
      <section className="band slipband">
        <div className="wrap">
          <form className="slip indentform" onSubmit={add} noValidate>
            <div className="k">New indent</div>
            <h2>Add products you need to buy</h2>
            <p className="note">Each product gets its own indent number. Start typing to pick a registered product. Anything not in the list is added as a new product.</p>
            <div className="grid g4">
              <div className="f wide combo">
                <label htmlFor="n_name">Product <i>*</i></label>
                <input id="n_name" ref={nameRef} autoComplete="off" role="combobox" aria-expanded={open && matches.length > 0} aria-controls="n_list"
                  value={f.text} placeholder="Type product name or barcode"
                  onChange={(e) => { setF((p) => ({ ...p, text: e.target.value, item: null })); setOpen(true); setHi(0); }}
                  onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={onNameKey} />
                {open && matches.length > 0 && (
                  <ul id="n_list" className="drop" role="listbox">
                    {matches.map((m, k) => (
                      <li key={m.code} role="option" aria-selected={k === hi} className={k === hi ? 'hi' : ''} onMouseDown={(e) => { e.preventDefault(); pick(m); }} onMouseEnter={() => setHi(k)}>
                        <b>{m.name}</b>
                        <span>{m.code} · {fmt(m.balance)} {m.unit} in stock · {m.last_cost != null ? 'last ' + rs(m.last_cost) : 'no rate yet'}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {f.item ? (
                  <div className="note">Registered · {f.item.code} · in stock {fmt(f.item.balance)} {f.item.unit} · last cost {f.item.last_cost != null ? rs(f.item.last_cost) + ' / ' + f.item.unit : 'not recorded'}
                    {pendingByCode[f.item.code] && <span className="warn"> · already pending: {pendingByCode[f.item.code].join(', ')}</span>}</div>
                ) : f.text.trim() ? <div className="note"><span className="newtag">New product</span></div> : null}
              </div>
              <div className="f"><label htmlFor="n_qty">Quantity <i>*</i></label>
                <input id="n_qty" ref={qtyRef} type="number" min="1" step="any" inputMode="decimal" value={f.qty} onChange={(e) => setF((p) => ({ ...p, qty: e.target.value }))} /></div>
              <div className="f"><label htmlFor="n_unit">Unit</label>
                {f.item ? <input id="n_unit" value={f.item.unit} disabled />
                  : <select id="n_unit" value={f.unit} onChange={(e) => setF((p) => ({ ...p, unit: e.target.value }))}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>}</div>
              <div className="f wide"><label htmlFor="n_note">Remarks</label><input id="n_note" placeholder="Optional: brand, size, urgency" value={f.note} onChange={(e) => setF((p) => ({ ...p, note: e.target.value }))} /></div>
              <div className="f addcell"><button type="submit">+ Add to list</button></div>
            </div>
            {err && <p className="err">{err}</p>}

            {list.length > 0 && (
              <>
                <div className="scroll" style={{ marginTop: 16 }}>
                  <table className="stack">
                    <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Last rate / unit</th><th className="num">Est. amount</th><th>Remarks</th><th /></tr></thead>
                    <tbody>
                      {list.map((r) => (
                        <tr key={r.key}>
                          <td data-l="Product"><b>{r.name}</b> {r.code ? <span className="note">{r.code}</span> : <span className="newtag">New</span>}</td>
                          <td data-l="Qty" className="num">{fmt(r.qty)} {r.unit}</td>
                          <td data-l="Last rate" className="num">{r.last_cost != null ? rs(r.last_cost) : '—'}</td>
                          <td data-l="Est. amount" className="num">{r.last_cost != null ? rs(r.qty * r.last_cost) : '—'}</td>
                          <td data-l="Remarks">{r.note}</td>
                          <td><button type="button" className="sm danger" onClick={() => setList((l) => l.filter((x) => x.key !== r.key))}>Remove</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="acts">
                  <button type="button" className="primary" disabled={busy} onClick={createAll}>{busy ? 'Creating…' : `Create ${list.length} indent${list.length > 1 ? 's' : ''}`}</button>
                  <button type="button" onClick={() => setList([])}>Clear list</button>
                </div>
              </>
            )}
          </form>

          {made.length > 0 && (
            <div className="madebar" role="status">
              <span>Created {made.map((m) => m.indent_no).join(', ')}</span>
              <button type="button" className="primary sm" onClick={() => makePdf(made)}>Download requirement file (PDF)</button>
              <button type="button" className="sm ghost" onClick={() => setMade([])} aria-label="Dismiss">✕</button>
            </div>
          )}
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <div className="head">
            <h2>Indents</h2>
            <div className="tools">
              <input type="search" placeholder="Search indent no. or product" aria-label="Search indents" value={q} onChange={(e) => setQ(e.target.value)} />
              <button type="button" onClick={exportCsv} disabled={!shown.length}>Download CSV</button>
            </div>
          </div>
          <div className="subtabs" role="tablist">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={(tab === k ? 'on ' : '') + (k === 'error' && counts.error ? 'haserr' : '')} onClick={() => setTab(k)}>
                {label} <span className="cnt">{fmt(counts[k] || 0)}</span>
              </button>
            ))}
          </div>

          {tab === 'pending' && (
            <div className="selbar">
              <span>{selRows.length ? `${selRows.length} selected` : 'Tick pending indents to put them in one requirement file.'}</span>
              <button type="button" className="primary sm" disabled={!selRows.length} onClick={() => makePdf(selRows)}>Generate requirement file (PDF)</button>
              {selRows.length > 0 && <button type="button" className="sm" onClick={() => setSel(new Set())}>Clear</button>}
            </div>
          )}
          {tab === 'error' && <p className="note">These indents received more than was asked for. The extra stock is already counted in the store.</p>}

          {!loaded ? <div className="empty">Loading indents…</div>
            : !shown.length ? <div className="empty">No {TABS.find((x) => x[0] === tab)[1].toLowerCase()} {tab === 'error' ? '' : 'indents'}.</div>
            : (
              <div className="scroll">
                <table className="stack">
                  <thead>
                    <tr>
                      {tab === 'pending' && <th><input type="checkbox" aria-label="Select all" checked={allOn} onChange={toggleAll} /></th>}
                      <th>Indent no.</th><th>Date</th><th>Product</th><th className="num">Asked</th><th className="num">Received</th>
                      <th className="num">{tab === 'error' ? 'Extra' : 'Pending'}</th><th className="num">Last rate / unit</th><th>By</th>
                      {tab === 'pending' && isAdmin && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((i) => (
                      <tr key={i.id} className={sel.has(i.id) ? 'sel' : ''}>
                        {tab === 'pending' && <td><input type="checkbox" aria-label={'Select ' + i.indent_no} checked={sel.has(i.id)} onChange={() => toggle(i.id)} /></td>}
                        <td data-l="Indent no."><b>{i.indent_no}</b></td>
                        <td data-l="Date" style={{ whiteSpace: 'nowrap' }}>{longDate(i.created_at)}</td>
                        <td data-l="Product">{i.product_name} {i.code ? <span className="note">{i.code}</span> : <span className="newtag">New</span>}{i.note && <div className="note">{i.note}</div>}</td>
                        <td data-l="Asked" className="num">{fmt(i.qty)} {i.unit}</td>
                        <td data-l="Received" className="num">{fmt(i.received_qty)}</td>
                        <td data-l={tab === 'error' ? 'Extra' : 'Pending'} className={'num' + (tab === 'error' ? ' low' : '')}>
                          {tab === 'error' ? '+' + fmt(Number(i.received_qty) - Number(i.qty)) : fmt(i.pending_qty)}
                        </td>
                        <td data-l="Last rate" className="num">{i.last_cost != null ? rs(i.last_cost) : '—'}</td>
                        <td data-l="By">{i.profiles?.full_name}</td>
                        {tab === 'pending' && isAdmin && <td><button type="button" className="sm danger" onClick={() => cancel(i.id)}>{armed === i.id ? 'Confirm cancel' : 'Cancel'}</button></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </section>
    </>
  );
}
