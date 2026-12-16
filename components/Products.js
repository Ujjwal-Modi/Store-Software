'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { CATEGORIES, UNITS, fmt, rs, when, longDate, downloadCsv, typeLabel, typePill } from '@/lib/format';

const isLow = (i) => Number(i.min_stock) > 0 && Number(i.balance) <= Number(i.min_stock);

// Stock value: by lot (update 20), else balance x last cost
const stockValue = (i) => ('stock_value' in i ? Number(i.stock_value) : i.last_cost != null ? Number(i.balance) * Number(i.last_cost) : null);

export default function Products({ stock, extrasOf = {}, extraReady = false, onBarcodes, racks = [], loaded, isAdmin, onEntry, say, initialShow = 'all', openId = null, setOpenId, openReady = false, openOn = false, lotReady = false, userId, indents = [], onIndentsMade }) {
  const [q, setQ] = useState('');
  const [show, setShow] = useState(initialShow);
  const [cat, setCat] = useState('');
  const [rack, setRack] = useState('');
  const [sel, setSel] = useState(() => new Set());
  const [indentOpen, setIndentOpen] = useState(false);
  const open = openId; // barcode of product whose details are open (kept by the parent so Back works)
  const setOpen = setOpenId;

  const ql = q.trim().toLowerCase();
  const list = stock.filter((i) => {
    if (ql && !(i.name.toLowerCase().includes(ql) || i.code.toLowerCase().includes(ql) || (i.rack_no || '').toLowerCase().includes(ql) || (i.product_code || '').toLowerCase().includes(ql) || (extrasOf[i.code] || []).some((b) => b.toLowerCase().includes(ql)))) return false;
    if (cat && i.category !== cat) return false;
    if (rack && (i.rack_no || '').trim().toUpperCase() !== rack.toUpperCase()) return false;
    if (show === 'in') return Number(i.balance) > 0;
    if (show === 'out') return Number(i.balance) <= 0;
    if (show === 'low') return isLow(i);
    if (show === 'critical') return !!i.critical;
    if (show === 'critlow') return !!i.critical && isLow(i);
    if (show === 'open') return i.opening_qty != null;
    return true;
  });

  function exportCsv() {
    downloadCsv(`products-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Item', 'Barcode', 'Product code', 'Category', 'Rack no.', 'Unit', 'Received', 'Issued', 'In stock', 'Low-stock level', 'Short by', 'Last cost per unit', 'Stock value', 'Registered on', ...(openReady ? ['Opening stock'] : [])],
      ...list.map((i) => [i.name, i.code, i.product_code || '', i.category, i.rack_no, i.unit, i.total_in, i.total_out, i.balance, i.min_stock || '', isLow(i) ? Number(i.min_stock) - Number(i.balance) : '', i.last_cost ?? '', stockValue(i) ?? '', new Date(i.created_at).toLocaleDateString('en-IN'), ...(openReady ? [i.opening_qty ?? 'Not entered'] : [])]),
    ]);
  }

  const current = open ? stock.find((i) => i.code === open) : null;

  const selItems = stock.filter((i) => sel.has(i.code));
  const allOn = list.length > 0 && list.every((i) => sel.has(i.code));
  function toggle(code) {
    setSel((s) => { const n = new Set(s); n.has(code) ? n.delete(code) : n.add(code); return n; });
  }
  function toggleAll() {
    setSel((s) => { const n = new Set(s); list.forEach((i) => (allOn ? n.delete(i.code) : n.add(i.code))); return n; });
  }

  return (
    <section className="band">
      <div className="wrap">
        <div className="head">
          <h2>All products <span className="count">{fmt(list.length)} of {fmt(stock.length)}</span></h2>
          <button type="button" onClick={exportCsv} disabled={!list.length}>Download CSV</button>
        </div>
        <div className="filters">
          <input type="search" placeholder="Search name, barcode, product code or rack" aria-label="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Stock filter" value={show} onChange={(e) => setShow(e.target.value)}>
            <option value="all">All products</option>
            <option value="in">In stock</option>
            <option value="out">Out of stock</option>
            <option value="low">Low stock</option>
            <option value="critical">Critical products</option>
            <option value="critlow">Critical and low stock</option>
            {openReady && <option value="open">Opening stock entered</option>}
          </select>
          <select aria-label="Category filter" value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">All categories</option>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
          <select aria-label="Rack filter" value={rack} onChange={(e) => setRack(e.target.value)}>
            <option value="">All racks</option>
            {racks.map((r) => <option key={r} value={r}>Rack {r}</option>)}
          </select>
        </div>

        {current && <Details item={current} lotReady={lotReady} extras={extrasOf[current.code] || []} extraReady={extraReady} onBarcodes={onBarcodes} isAdmin={isAdmin} onClose={() => setOpen(null)} onEntry={onEntry} say={say} openReady={openReady} openOn={openOn} />}

        {list.length > 0 && (
          <div className="selbar">
            <button type="button" className="sm" onClick={toggleAll}>{allOn ? 'Unselect all' : `Select all (${fmt(list.length)})`}</button>
            {selItems.length > 0 && <span>{selItems.length} selected</span>}
            <button type="button" className="primary sm" disabled={!selItems.length} onClick={() => setIndentOpen(true)}>Create indent</button>
            {selItems.length > 0 && <button type="button" className="sm" onClick={() => setSel(new Set())}>Clear</button>}
          </div>
        )}

        {indentOpen && selItems.length > 0 && (
          <IndentModal items={selItems} indents={indents} userId={userId} say={say}
            onClose={() => setIndentOpen(false)}
            onDone={() => { setIndentOpen(false); setSel(new Set()); onIndentsMade?.(); }} />
        )}

        {!loaded ? <div className="empty">Loading products…</div>
          : !stock.length ? <div className="empty">No products yet.</div>
          : !list.length ? <div className="empty">No products match these filters.</div>
          : (
            <table className="stack">
              <thead><tr><th className="pick"><input type="checkbox" aria-label="Select all" checked={allOn} onChange={toggleAll} /></th><th>Item</th><th>Barcode</th><th>Category</th><th>Rack no.</th><th className="num">In stock</th>{(show === 'low' || show === 'critlow') && <><th className="num">Required (alert level)</th><th className="num">Short by</th></>}</tr></thead>
              <tbody>
                {list.map((i) => (
                  <tr key={i.code} className={'click' + (open === i.code || sel.has(i.code) ? ' sel' : '')} tabIndex={0}
                    onClick={() => { setOpen(i.code); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                    onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setOpen(i.code)}>
                    <td className="pick" onClick={(e) => { e.stopPropagation(); toggle(i.code); }}>
                      <input type="checkbox" aria-label={'Select ' + i.name} checked={sel.has(i.code)} onChange={() => toggle(i.code)} onClick={(e) => e.stopPropagation()} />
                    </td>
                    <td data-l="Item"><b>{i.name}</b>{i.critical && <span className="crittag">Critical</span>}</td>
                    <td data-l="Barcode">{i.code}</td>
                    <td data-l="Category">{i.category}</td>
                    <td data-l="Rack no.">{i.rack_no}</td>
                    <td data-l="In stock" className={'num' + (isLow(i) ? ' low' : Number(i.balance) <= 0 ? ' zero' : '')}>
                      {fmt(i.balance)} {i.unit}{isLow(i) ? ' ⚠' : ''}
                    </td>
                    {(show === 'low' || show === 'critlow') && <>
                      <td data-l="Required" className="num">{fmt(i.min_stock)} {i.unit}</td>
                      <td data-l="Short by" className="num low">{fmt(Math.max(Number(i.min_stock) - Number(i.balance), 0))}</td>
                    </>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>
    </section>
  );
}

function IndentModal({ items, indents, userId, say, onClose, onDone }) {
  const [qty, setQty] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const refs = useRef([]);

  const pendingByCode = useMemo(() => {
    const m = {};
    for (const i of indents) if (i.status === 'pending' && i.code) (m[i.code] ||= []).push(i.indent_no);
    return m;
  }, [indents]);

  useEffect(() => {
    setTimeout(() => refs.current[0]?.focus(), 0);
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [busy, onClose]);

  function onKey(e, k) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (k < items.length - 1) refs.current[k + 1]?.focus();
    else save();
  }

  async function save() {
    if (busy) return;
    setErr('');
    const missing = items.filter((i) => !(Number(qty[i.code]) > 0));
    if (missing.length) {
      setErr(`Enter a quantity for ${missing.length === 1 ? missing[0].name : missing.length + ' products'}.`);
      refs.current[items.indexOf(missing[0])]?.focus();
      return;
    }
    setBusy(true);
    const { data, error } = await supabase.from('indents').insert(items.map((i) => ({
      code: i.code, product_name: i.name, unit: i.unit, qty: Number(qty[i.code]), last_cost: i.last_cost ?? null, created_by: userId,
    }))).select('id, indent_no');
    setBusy(false);
    if (error) return setErr('Could not create indents: ' + error.message);
    data.sort((a, b) => a.id - b.id);
    say(`${data.length} indent${data.length > 1 ? 's' : ''} created: ${data.map((d) => d.indent_no).join(', ')}`);
    onDone();
  }

  return (
    <div className="modalshade" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ind_title">
        <div className="details-top">
          <h2 id="ind_title">Create indent <span className="count">{items.length} product{items.length > 1 ? 's' : ''}</span></h2>
          <button type="button" className="sm" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>
        <div className="modalbody">
          <table className="mlist">
            <thead><tr><th>Product</th><th className="num">In stock</th><th className="num">Quantity</th></tr></thead>
            <tbody>
              {items.map((i, k) => (
                <tr key={i.code}>
                  <td><b>{i.name}</b>{i.critical && <span className="crittag">Critical</span>}
                    <div className="note">{i.code}{pendingByCode[i.code] && <span className="warn"> · pending: {pendingByCode[i.code].join(', ')}</span>}</div></td>
                  <td className="num">{fmt(i.balance)} {i.unit}</td>
                  <td className="num"><div className="qtycell">
                    <input ref={(el) => (refs.current[k] = el)} type="number" min="0" step="any" inputMode="decimal" aria-label={'Quantity of ' + i.name}
                      value={qty[i.code] ?? ''} onChange={(e) => setQty((q) => ({ ...q, [i.code]: e.target.value }))} onKeyDown={(e) => onKey(e, k)} />
                    <span>{i.unit}</span></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {err && <p className="err">{err}</p>}
        <div className="acts">
          <button type="button" className="primary" disabled={busy} onClick={save}>{busy ? 'Creating…' : `Create ${items.length} indent${items.length > 1 ? 's' : ''}`}</button>
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function Details({ item, lotReady = false, extras = [], extraReady = false, onBarcodes, isAdmin, onClose, onEntry, say, openReady = false, openOn = false }) {
  const [hist, setHist] = useState(null);
  const [lots, setLots] = useState(null); // stock left by vendor / barcode

  useEffect(() => {
    if (!lotReady) return;
    setLots(null);
    supabase.from('lot_balance').select('id, created_at, vendor, barcode, is_opening, gate_pass_id, doc_no, qty, cost, left_qty')
      .eq('code', item.code).gt('left_qty', 0).order('created_at').order('id')
      .then(({ data, error }) => setLots(error ? [] : data));
  }, [item.code, item.balance, item.stock_value, lotReady]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setHist(null);
    setEdit(null);
    supabase
      .from('movements')
      .select('id, type, qty, cost, party, designation, plant, place, doc_no, rack_no, note, created_at, profiles(full_name)' + (openReady ? ', is_opening' : ''))
      .eq('code', item.code)
      .order('created_at', { ascending: false })
      .limit(500)
      .then(async ({ data, error }) => {
        if (!error) return setHist(data);
        // Database not updated yet: load without the new columns
        const old = await supabase.from('movements').select('id, type, qty, party, designation, plant, doc_no, rack_no, note, created_at, profiles(full_name)')
          .eq('code', item.code).order('created_at', { ascending: false }).limit(500);
        setHist(old.error ? [] : old.data);
      });
  }, [item.code, item.balance, openReady]);

  async function saveEdit(e) {
    e.preventDefault();
    if (!edit.name.trim()) return say('Item name can’t be empty.', true);
    setBusy(true);
    const { error } = await supabase.from('items').update({
      name: edit.name.trim(), category: edit.category || null, unit: edit.unit,
      rack_no: edit.rack_no.trim().toUpperCase() || null, min_stock: Number(edit.min_stock) || 0,
      // Only sent once update 8 has added the critical column
      ...('critical' in item ? { critical: !!edit.critical } : {}),
      // Only sent once update 18 has added the product code column
      ...('product_code' in item ? { product_code: edit.product_code.trim() || null } : {}),
    }).eq('code', item.code);
    setBusy(false);
    if (error) return say('Could not update: ' + error.message, true);
    say('Product details updated');
    setEdit(null);
  }

  function exportHistory() {
    downloadCsv(`${item.code}-history.csv`, [
      ['Date time', 'Type', 'Qty', 'Unit', 'Supplier / Issued to', 'Designation', 'Plant', 'Invoice / GRN no.', 'Rack no.', 'Remarks', 'Entered by'],
      ...(hist || []).slice().reverse().map((m) => [when(m.created_at), typeLabel(m), m.qty, item.unit, m.party, m.designation, m.plant, m.doc_no, m.rack_no, m.note, m.profiles?.full_name]),
    ]);
  }

  const set = (k) => (e) => setEdit((p) => ({ ...p, [k]: e.target.value }));

  // Extra barcodes (same product from another company, etc.)
  const [newCode, setNewCode] = useState('');
  const [codeBusy, setCodeBusy] = useState(false);
  const [armedCode, setArmedCode] = useState(null);
  async function addBarcode(e) {
    e.preventDefault();
    const b = newCode.trim();
    if (!b) return;
    setCodeBusy(true);
    const { error } = await supabase.from('item_barcodes').insert({ barcode: b, code: item.code });
    setCodeBusy(false);
    if (error) return say(error.message, true);
    say(`Barcode ${b} linked to ${item.name}`);
    setNewCode('');
    onBarcodes?.();
  }
  async function removeBarcode(b) {
    if (armedCode !== b) {
      setArmedCode(b);
      setTimeout(() => setArmedCode((x) => (x === b ? null : x)), 4000);
      return;
    }
    setArmedCode(null);
    const { error } = await supabase.from('item_barcodes').delete().eq('barcode', b);
    if (error) return say('Could not remove: ' + error.message, true);
    say(`Barcode ${b} removed from ${item.name}`);
    onBarcodes?.();
  }

  const [copied, setCopied] = useState(false);
  async function copyCode() {
    try {
      await navigator.clipboard.writeText(item.code);
    } catch {
      // Fallback for browsers that block the clipboard API (e.g. non-HTTPS)
      const t = document.createElement('textarea');
      t.value = item.code; document.body.appendChild(t); t.select();
      document.execCommand('copy'); t.remove();
    }
    setCopied(true);
    say('Barcode copied');
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="details">
      <div className="details-top">
        <div>
          <div className="k">Product details</div>
          <h2>{item.name}</h2>
          <div className="code">Barcode {item.code}
            <button type="button" className="copy" onClick={copyCode} aria-label="Copy barcode" title={copied ? 'Copied' : 'Copy barcode'}>
              {copied ? (
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
              )}
            </button>
          </div>
        </div>
        <button type="button" className="sm" onClick={onClose} aria-label="Close details">✕ Close</button>
      </div>

      {edit ? (
        <form onSubmit={saveEdit} noValidate>
          <div className="grid">
            <div className="f full"><label htmlFor="d_name">Item name</label><input id="d_name" value={edit.name} onChange={set('name')} /></div>
            <div className="f"><label htmlFor="d_cat">Category</label>
              <select id="d_cat" value={edit.category} onChange={set('category')}><option value="">—</option>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></div>
            <div className="f"><label htmlFor="d_unit">Unit</label>
              <select id="d_unit" value={edit.unit} onChange={set('unit')}>{[...new Set([edit.unit, ...UNITS])].map((u) => <option key={u}>{u}</option>)}</select></div>
            <div className="f"><label htmlFor="d_rack">Rack number</label><input id="d_rack" value={edit.rack_no} onChange={set('rack_no')} /></div>
            <div className="f"><label htmlFor="d_min">Low-stock alert at</label><input id="d_min" type="number" min="0" value={edit.min_stock} onChange={set('min_stock')} /></div>
            {'product_code' in item && <div className="f"><label htmlFor="d_pcode">Product code</label><input id="d_pcode" value={edit.product_code} onChange={set('product_code')} /></div>}
            {'critical' in item && (
              <div className="f full">
                <label className="chk" htmlFor="d_crit">
                  <input id="d_crit" type="checkbox" checked={!!edit.critical} onChange={(e) => setEdit((p) => ({ ...p, critical: e.target.checked }))} />
                  <span>Critical product</span>
                </label>
              </div>
            )}
          </div>
          <div className="acts">
            <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
            <button type="button" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <dl className="facts">
            <div><dt>In stock</dt><dd className={isLow(item) ? 'low' : ''}>{fmt(item.balance)} {item.unit}</dd></div>
            <div><dt>Total received</dt><dd>{fmt(item.total_in)}</dd></div>
            <div><dt>Total issued</dt><dd>{fmt(item.total_out)}</dd></div>
            {'product_code' in item && <div><dt>Product code</dt><dd>{item.product_code || '—'}</dd></div>}
            <div><dt>Category</dt><dd>{item.category || '—'}</dd></div>
            <div><dt>Rack no.</dt><dd>{item.rack_no || '—'}</dd></div>
            <div><dt>Last cost / unit</dt><dd>{item.last_cost != null ? rs(item.last_cost) : '—'}</dd></div>
            <div><dt>In stock value</dt><dd>{stockValue(item) != null ? rs(stockValue(item)) : '—'}</dd></div>
            {'critical' in item && <div><dt>Critical product</dt><dd className={item.critical ? 'low' : ''}>{item.critical ? 'Yes' : 'No'}</dd></div>}
            {openReady && <div><dt>Opening stock</dt><dd className={item.opening_qty == null ? 'txt' : ''}>{item.opening_qty == null ? 'Not entered' : `${fmt(item.opening_qty)} ${item.unit}`}</dd>{item.opening_at && <small className="note">{longDate(item.opening_at)}</small>}</div>}
            <div><dt>Low-stock alert</dt><dd>{Number(item.min_stock) > 0 ? fmt(item.min_stock) : 'Off'}</dd></div>
            <div><dt>Registered on</dt><dd>{new Date(item.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</dd></div>
          </dl>
          <div className="acts">
            <button type="button" className="primary in-btn" onClick={() => onEntry(item.code, 'in')}>▼ Stock IN</button>
            <button type="button" className="primary out-btn" onClick={() => onEntry(item.code, 'out')} disabled={Number(item.balance) <= 0}>▲ Stock OUT</button>
            {openOn && item.opening_qty == null && <button type="button" className="primary open-btn" onClick={() => onEntry(item.code, 'opening')}>◆ Opening stock</button>}
            {isAdmin && <button type="button" onClick={() => setEdit({ name: item.name, category: item.category || '', unit: item.unit, rack_no: item.rack_no || '', min_stock: item.min_stock || '', critical: !!item.critical, product_code: item.product_code || '' })}>Edit details</button>}
            <button type="button" onClick={exportHistory} disabled={!hist?.length}>Download history</button>
          </div>
        </>
      )}

      {extraReady && (
        <>
          <h3 className="sub">Other barcodes <span className="count">{fmt(extras.length)}</span></h3>
          {extras.length > 0 && (
            <ul className="xcodes">
              {extras.map((b) => (
                <li key={b}>
                  <span>{b}</span>
                  {isAdmin && (
                    <button type="button" className={'sm' + (armedCode === b ? ' danger' : '')} onClick={() => removeBarcode(b)}>
                      {armedCode === b ? 'Click again to remove' : 'Remove'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form className="xadd" onSubmit={addBarcode} noValidate>
            <input value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="Scan or type another barcode" aria-label="Another barcode"
              autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="done" />
            <button className="primary sm" disabled={codeBusy || !newCode.trim()}>{codeBusy ? 'Adding…' : 'Add barcode'}</button>
          </form>
        </>
      )}

      {lotReady && Number(item.balance) > 0 && (
        <>
          <h3 className="sub">Stock by vendor</h3>
          {lots === null ? <div className="empty">Loading…</div> : !lots.length ? <div className="empty">No stock left in any lot.</div> : (
            <div className="scroll hist">
              <table className="stack">
                <thead><tr><th>Received</th><th>Vendor</th><th>Barcode</th><th>Invoice no.</th><th className="num">Left</th><th className="num">Cost / unit</th><th className="num">Value</th></tr></thead>
                <tbody>
                  {lots.map((l) => (
                    <tr key={l.id}>
                      <td data-l="Received" style={{ whiteSpace: 'nowrap' }}>{longDate(l.created_at)}</td>
                      <td data-l="Vendor">{l.vendor || (l.is_opening ? 'Opening stock' : l.gate_pass_id ? 'Back on gate pass' : '—')}</td>
                      <td data-l="Barcode">{l.barcode}</td>
                      <td data-l="Invoice no.">{l.doc_no}</td>
                      <td data-l="Left" className="num">{fmt(l.left_qty)} {item.unit}</td>
                      <td data-l="Cost / unit" className="num">{l.cost != null ? rs(l.cost) : '—'}</td>
                      <td data-l="Value" className="num">{l.cost != null ? rs(Number(l.left_qty) * Number(l.cost)) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <h3 className="sub">History</h3>
      {hist === null ? <div className="empty">Loading history…</div> : !hist.length ? <div className="empty">No entries yet.</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>When</th><th>Type</th><th className="num">Qty</th><th className="num">Rate</th><th>Supplier / Issued to</th><th>Plant / Place</th><th>Invoice no.</th><th>Rack</th><th>By</th></tr></thead>
            <tbody>
              {hist.map((m) => (
                <tr key={m.id}>
                  <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                  <td data-l="Type"><span className={'pill ' + typePill(m)}>{typeLabel(m)}</span></td>
                  <td data-l="Qty" className="num">{fmt(m.qty)}</td>
                  <td data-l="Rate" className="num">{m.cost != null ? rs(m.cost) : ''}</td>
                  <td data-l="Supplier / Issued to">{m.party}{m.designation && <div className="note">{m.designation}</div>}{m.note && <div className="note">{m.note}</div>}</td>
                  <td data-l="Plant / Place">{m.plant}{m.place && <div className="note">{m.place}</div>}</td>
                  <td data-l="Invoice no.">{m.doc_no}</td>
                  <td data-l="Rack">{m.rack_no}</td>
                  <td data-l="By">{m.profiles?.full_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
