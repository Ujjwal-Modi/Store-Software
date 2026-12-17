'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { CATEGORIES, UNITS, fmt, rs, when, longDate, downloadCsv, typeLabel, typePill } from '@/lib/format';
import Combo from './Combo';
import { fetchAll } from '@/lib/fetchAll';

// Racks holding stock (update 22), else the product's rack
const racksOf = (i) => ('racks' in i ? i.racks || '' : i.rack_no || '');
const rackList = (i) => ('racks' in i ? (i.racks || '').split(', ').filter(Boolean) : [i.rack_no].filter(Boolean)).map((r) => r.trim().toUpperCase());

const isLow = (i) => Number(i.min_stock) > 0 && Number(i.balance) <= Number(i.min_stock);

// Stock value: by lot (update 20), else balance x last cost
const stockValue = (i) => ('stock_value' in i ? Number(i.stock_value) : i.last_cost != null ? Number(i.balance) * Number(i.last_cost) : null);

export default function Products({ stock, extrasOf = {}, extraReady = false, onBarcodes, racks = [], loaded, isAdmin, onEntry, say, initialShow = 'all', openId = null, setOpenId, openReady = false, openOn = false, lotReady = false, rackReady = false, bcRackReady = false, onRackMoved, userId, indents = [], onIndentsMade }) {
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
    if (ql && !(i.name.toLowerCase().includes(ql) || i.code.toLowerCase().includes(ql) || racksOf(i).toLowerCase().includes(ql) || (i.rack_no || '').toLowerCase().includes(ql) || (i.product_code || '').toLowerCase().includes(ql) || (extrasOf[i.code] || []).some((b) => b.toLowerCase().includes(ql)))) return false;
    if (cat && i.category !== cat) return false;
    if (rack && !rackList(i).includes(rack.toUpperCase())) return false;
    if (show === 'in') return Number(i.balance) > 0;
    if (show === 'out') return Number(i.balance) <= 0;
    if (show === 'low') return isLow(i);
    if (show === 'critical') return !!i.critical;
    if (show === 'critlow') return !!i.critical && isLow(i);
    if (show === 'open') return i.opening_qty != null;
    return true;
  });

  const [csvBusy, setCsvBusy] = useState(false);
  // One row per barcode per rack holding stock. With update 23 the database keeps each barcode's stock
  // on each rack. Before it, rack stock (update 22) is per product, so each rack's quantity is shared
  // out to the barcodes whose Stock IN lots are on that rack (update 20). Barcodes with no stock get one
  // row with no rack. Product totals repeat on each row: add up "Qty of this barcode on this rack".
  async function exportCsv() {
    const NO = '\u0000';                      // key for stock without a rack number
    const rk = (r) => (r == null || r === '' ? NO : r);
    const rackRows = {};                       // code -> [{ rack, qty }]
    const lotRows = {};                        // code -> [{ rack, barcode, left }]
    const exact = {};                          // code -> { rack -> { barcode -> qty } } (update 23)
    setCsvBusy(true);
    if (bcRackReady) {
      const { data, error } = await fetchAll(() => supabase.from('rack_barcode_stock').select('code, barcode, rack_no, qty').gt('qty', 0).order('code').order('barcode').order('rack_no'));
      setCsvBusy(false);
      if (error) return say?.('Could not load rack stock: ' + error.message);
      for (const r of data) ((exact[r.code] ||= {})[rk(r.rack_no)] ||= {})[r.barcode] = Number(r.qty);
    }
    const [rs1, rs2] = bcRackReady ? [{ data: [], error: null }, { data: [], error: null }] : await Promise.all([
      rackReady ? fetchAll(() => supabase.from('rack_stock').select('code, rack_no, qty').gt('qty', 0).order('code').order('rack_no')) : { data: [], error: null },
      lotReady ? fetchAll(() => supabase.from('lot_balance').select('id, code, rack_no, barcode, left_qty').gt('left_qty', 0).order('id')) : { data: [], error: null },
    ]);
    setCsvBusy(false);
    if (rs1.error) return say?.('Could not load rack stock: ' + rs1.error.message);
    if (rs2.error) return say?.('Could not load stock by barcode: ' + rs2.error.message);
    for (const r of rs1.data) (rackRows[r.code] ||= []).push({ rack: rk(r.rack_no), qty: Number(r.qty) });
    for (const l of rs2.data) (lotRows[l.code] ||= []).push({ rack: rk(l.rack_no), barcode: l.barcode || l.code, left: Number(l.left_qty) });

    const want = rack ? rack.trim().replace(/\s+/g, ' ').toUpperCase() : '';
    const byNum = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
    const rows = [];
    for (const i of list) {
      // Racks of this product and what each holds
      let racksHere = bcRackReady
        ? Object.entries(exact[i.code] || {}).map(([r, bc]) => ({ rack: r, qty: Object.values(bc).reduce((a, b) => a + b, 0) }))
        : rackReady
        ? (rackRows[i.code] || []).map((r) => ({ ...r }))
        : Number(i.balance) > 0 ? [{ rack: rk((i.rack_no || '').trim().toUpperCase()), qty: Number(i.balance) }] : [];
      racksHere.sort((a, b) => b.qty - a.qty || byNum(a.rack, b.rack));
      const lots = (lotRows[i.code] || []).map((l) => (rackReady ? l : { ...l, rack: racksHere[0]?.rack ?? NO }));

      // Stock left per barcode, and per barcode on each rack
      const left = {}, onRack = {};
      for (const l of lots) {
        left[l.barcode] = (left[l.barcode] || 0) + l.left;
        const k = l.rack + '|' + l.barcode;
        onRack[k] = (onRack[k] || 0) + l.left;
      }
      const alloc = racksHere.map((r) => (bcRackReady ? { ...exact[i.code][r.rack] } : {}));
      const gap = racksHere.map((r) => (bcRackReady ? 0 : r.qty));
      const give = (n, b, q) => { if (q > 0) { alloc[n][b] = (alloc[n][b] || 0) + q; gap[n] -= q; left[b] -= q; } };
      // 1. Barcodes whose lots are on the rack
      racksHere.forEach((r, n) => {
        const here = Object.keys(left).filter((b) => onRack[r.rack + '|' + b] > 0).sort((a, b) => onRack[r.rack + '|' + b] - onRack[r.rack + '|' + a] || byNum(a, b));
        for (const b of here) give(n, b, Math.min(onRack[r.rack + '|' + b], gap[n], left[b]));
      });
      // 2. Stock moved onto a rack: barcodes with stock left over
      racksHere.forEach((r, n) => {
        for (const b of Object.keys(left).sort((a, c) => left[c] - left[a] || byNum(a, c))) if (gap[n] > 0 && left[b] > 0) give(n, b, Math.min(left[b], gap[n]));
        if (gap[n] > 0) give(n, i.code, gap[n]);   // 3. Anything else: main barcode
      });

      const shown = new Set();
      const line = (barcode, r, qty) => {
        shown.add(barcode);
        rows.push([i.name, barcode, i.code, i.product_code || '', i.category, r, qty, i.unit, i.balance, i.total_in, i.total_out, i.min_stock || '', isLow(i) ? Number(i.min_stock) - Number(i.balance) : '', i.last_cost ?? '', stockValue(i) ?? '', new Date(i.created_at).toLocaleDateString('en-IN'), ...(openReady ? [i.opening_qty ?? 'Not entered'] : [])]);
      };
      racksHere.forEach((r, n) => {
        const name = r.rack === NO ? 'No rack' : r.rack;
        if (want && name.toUpperCase() !== want) return;
        const codes = Object.keys(alloc[n]).filter((b) => alloc[n][b] > 0)
          .sort((a, b) => (a === i.code ? -1 : b === i.code ? 1 : alloc[n][b] - alloc[n][a] || byNum(a, b)));
        for (const b of codes) line(b, name, Math.round(alloc[n][b] * 1000) / 1000);
      });
      // Barcodes with no stock on any rack: one row each, so every barcode of the product is listed
      if (!want) for (const b of [i.code, ...(extrasOf[i.code] || [])]) if (!shown.has(b)) line(b, '', 0);
    }
    downloadCsv(`products-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Item', 'Barcode', 'Main barcode', 'Product code', 'Category', 'Rack no.', 'Qty of this barcode on this rack', 'Unit', 'Total in stock (all racks, all barcodes)', 'Received', 'Issued', 'Low-stock level', 'Short by', 'Last cost per unit', 'Stock value (all racks)', 'Registered on', ...(openReady ? ['Opening stock'] : [])],
      ...rows,
    ]);
  }

  const current = open ? stock.find((i) => i.code === open) : null;

  // Search dropdown: every product, matched by name, barcode, extra barcodes, product code or rack
  const searchOpts = useMemo(() => stock.map((i) => ({
    key: i.code,
    label: i.name,
    sub: [i.code, racksOf(i) && 'Rack ' + racksOf(i), fmt(i.balance) + ' ' + (i.unit || '')].filter(Boolean).join(' · '),
    search: [i.code, i.product_code, racksOf(i), i.rack_no, ...(extrasOf[i.code] || [])].filter(Boolean).join(' '),
  })), [stock, extrasOf]);
  function openFromSearch(o) {
    if (!o) return;
    setQ('');
    setOpen(o.key);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  const searchBox = (
    <Combo id="prod_search" free text={q} onText={setQ} onPick={openFromSearch} options={ql ? searchOpts : []} max={20}
      placeholder="Search name, barcode, product code or rack" ariaLabel="Search products" />
  );

  // A product is open: its own page, with only the search box above it
  if (open && (current || !loaded)) {
    return (
      <section className="band">
        <div className="wrap">
          <div className="prod-search">{searchBox}</div>
          {current
            ? <Details key={current.code} item={current} lotReady={lotReady} extras={extrasOf[current.code] || []} extraReady={extraReady} onBarcodes={onBarcodes} isAdmin={isAdmin} onClose={() => setOpen(null)} onEntry={onEntry} say={say} openReady={openReady} openOn={openOn} rackReady={rackReady} bcRackReady={bcRackReady} racks={racks} onRackMoved={onRackMoved} />
            : <div className="empty">Loading product…</div>}
        </div>
      </section>
    );
  }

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
          <button type="button" onClick={exportCsv} disabled={!list.length || csvBusy}>{csvBusy ? 'Preparing…' : 'Download CSV'}</button>
        </div>
        <div className="filters">
          {searchBox}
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
                  <tr key={i.code} className={'click' + (sel.has(i.code) ? ' sel' : '')} tabIndex={0}
                    onClick={() => { setOpen(i.code); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                    onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setOpen(i.code)}>
                    <td className="pick" onClick={(e) => { e.stopPropagation(); toggle(i.code); }}>
                      <input type="checkbox" aria-label={'Select ' + i.name} checked={sel.has(i.code)} onChange={() => toggle(i.code)} onClick={(e) => e.stopPropagation()} />
                    </td>
                    <td data-l="Item"><b>{i.name}</b>{i.critical && <span className="crittag">Critical</span>}</td>
                    <td data-l="Barcode">{i.code}</td>
                    <td data-l="Category">{i.category}</td>
                    <td data-l="Rack no.">{racksOf(i)}</td>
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

function Details({ item, lotReady = false, extras = [], extraReady = false, onBarcodes, isAdmin, onClose, onEntry, say, openReady = false, openOn = false, rackReady = false, bcRackReady = false, racks = [], onRackMoved }) {
  // ---- Stock by rack (update 22), barcode by barcode (update 23) ----
  const [rackRows, setRackRows] = useState(null);
  const [rackMoves, setRackMoves] = useState([]);
  const [rackTick, setRackTick] = useState(0);
  const [rackCodes, setRackCodes] = useState({}); // rack -> barcodes with stock left there
  const [bcRows, setBcRows] = useState([]);       // update 23: { barcode, rack_no, qty } with stock
  const [mv, setMv] = useState(null);         // move form: { from, barcode, to, qty, note }
  const [mvBusy, setMvBusy] = useState(false);
  const [mvErr, setMvErr] = useState('');
  const [undo, setUndo] = useState(null);     // rack move being undone: { id, reason }
  const NO_RACK = '-';
  const rackName = (r) => (r ? 'Rack ' + r : 'No rack number');
  useEffect(() => {
    if (!rackReady) return;
    setRackRows(null);
    // Every rack the product has been on (merged products bring their racks with them), empty ones too
    supabase.from('rack_stock').select('rack_no, qty').eq('code', item.code)
      .then(({ data, error }) => setRackRows(error ? [] : [...data].sort((a, b) => Number(b.qty) - Number(a.qty) || String(a.rack_no || '').localeCompare(String(b.rack_no || ''), undefined, { numeric: true }))));
    // Barcodes with stock left on each rack: exact (update 23), else from the Stock IN lots
    if (bcRackReady) supabase.from('rack_barcode_stock').select('barcode, rack_no, qty').eq('code', item.code).gt('qty', 0)
      .then(({ data, error }) => {
        const rows = (error ? [] : data).sort((a, b) => (a.barcode === item.code ? -1 : b.barcode === item.code ? 1 : Number(b.qty) - Number(a.qty) || a.barcode.localeCompare(b.barcode, undefined, { numeric: true })));
        setBcRows(rows);
        const by = {};
        for (const r of rows) (by[r.rack_no || NO_RACK] ||= []).push(`${r.barcode} (${fmt(r.qty)})`);
        setRackCodes(by);
      });
    else supabase.from('lot_balance').select('rack_no, barcode, left_qty').eq('code', item.code).gt('left_qty', 0)
      .then(({ data, error }) => {
        const by = {};
        for (const l of error ? [] : data) (by[l.rack_no || NO_RACK] ||= new Set()).add(l.barcode);
        setRackCodes(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, [...v]])));
      });
    supabase.from('rack_moves').select((bcRackReady ? 'barcode, ' : '') + 'id, from_rack, to_rack, qty, note, created_at, removed_at, remove_reason, profiles!rack_moves_created_by_fkey(full_name)')
      .eq('code', item.code).order('created_at', { ascending: false }).limit(200)
      .then(({ data, error }) => setRackMoves(error ? [] : data));
  }, [item.code, item.balance, rackReady, bcRackReady, rackTick]);
  // Barcodes on the rack chosen to move from (update 23); the move takes one barcode at a time
  const mvCodes = mv && bcRackReady ? bcRows.filter((r) => (r.rack_no || NO_RACK) === mv.from) : [];
  const mvBarcode = mvCodes.length === 1 ? mvCodes[0].barcode : mv?.barcode || '';
  const mvFrom = !mv || !rackRows ? null : bcRackReady
    ? mvCodes.find((r) => r.barcode === mvBarcode) || null
    : rackRows.find((r) => (r.rack_no || NO_RACK) === mv.from) || null;
  const toOptions = racks.map((r) => ({ key: r, label: r }));
  async function saveMove(e) {
    e.preventDefault();
    setMvErr('');
    const qty = Number(mv.qty);
    const to = mv.to.trim().replace(/\s+/g, ' ').toUpperCase();
    if (bcRackReady && mv.from && mvCodes.length > 1 && !mvBarcode) return setMvErr('Choose the barcode to move.');
    if (!mvFrom) return setMvErr('Choose the rack to move from.');
    if (!to) return setMvErr('Enter the rack to move to.');
    if (to === (mvFrom.rack_no || '')) return setMvErr('Choose two different racks.');
    if (!(qty > 0)) return setMvErr('Enter a quantity greater than zero.');
    if (qty > Number(mvFrom.qty)) return setMvErr(`Only ${fmt(mvFrom.qty)} ${item.unit} on ${rackName(mvFrom.rack_no).replace(/^R/, 'r').replace(/^N/, 'n')}.`);
    setMvBusy(true);
    const { error } = await supabase.rpc('move_rack', { p_code: item.code, p_from: mvFrom.rack_no, p_to: to, p_qty: qty, p_note: mv.note.trim() || null, ...(bcRackReady ? { p_barcode: mvBarcode } : {}) });
    setMvBusy(false);
    if (error) return setMvErr(error.message.replace(/\.?$/, '.'));
    say(`Moved ${fmt(qty)} ${item.unit} of ${item.name}${bcRackReady && mvBarcode !== item.code ? ' (barcode ' + mvBarcode + ')' : ''} from ${rackName(mvFrom.rack_no).replace(/^R/, 'r').replace(/^N/, 'n')} to rack ${to}`);
    setMv(null);
    setRackTick((t) => t + 1);
    onRackMoved?.();
  }
  async function undoMove(e) {
    e.preventDefault();
    if (undo.reason.trim().length < 3) return say('Enter the reason.', true);
    const { error } = await supabase.rpc('remove_rack_move', { p_id: undo.id, p_reason: undo.reason });
    if (error) return say(error.message, true);
    say('Rack move undone');
    setUndo(null);
    setRackTick((t) => t + 1);
    onRackMoved?.();
  }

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
      .select('id, type, qty, cost, party, designation, plant, place, doc_no, rack_no, note, created_at, profiles(full_name)' + (openReady ? ', is_opening' : '') + (lotReady ? ', scanned_barcode' : ''))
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
  }, [item.code, item.balance, openReady, lotReady]);

  // Every rack the product is on: with the quantity on each (update 22), else every rack it was received on
  const allRacks = useMemo(() => {
    const norm = (r) => (r || '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (rackReady && rackRows) {
      return rackRows.map((r) => `${r.rack_no || 'No rack'} (${fmt(r.qty)})`);
    }
    const seen = [...new Set([item.rack_no, ...(hist || []).filter((m) => m.type === 'in').map((m) => m.rack_no)].map(norm).filter(Boolean))];
    return seen.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  }, [rackReady, rackRows, hist, item.rack_no]);

  async function saveEdit(e) {
    e.preventDefault();
    if (!edit.name.trim()) return say('Item name can’t be empty.', true);
    setBusy(true);
    const { error } = await supabase.from('items').update({
      name: edit.name.trim(), category: edit.category || null, unit: edit.unit,
      min_stock: Number(edit.min_stock) || 0,
      // Racks are kept per entry now; the single rack field is only edited on an older database
      ...(rackReady ? {} : { rack_no: edit.rack_no.trim().toUpperCase() || null }),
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
      ['Date time', 'Type', 'Barcode', 'Qty', 'Unit', 'Supplier / Issued to', 'Designation', 'Plant', 'Invoice / GRN no.', 'Rack no.', 'Remarks', 'Entered by'],
      ...(hist || []).slice().reverse().map((m) => [when(m.created_at), typeLabel(m), m.scanned_barcode || item.code, m.qty, item.unit, m.party, m.designation, m.plant, m.doc_no, m.rack_no, m.note, m.profiles?.full_name]),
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
            {!rackReady && <div className="f"><label htmlFor="d_rack">Rack number</label><input id="d_rack" value={edit.rack_no} onChange={set('rack_no')} /></div>}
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
            <div><dt>{allRacks.length > 1 ? 'Rack nos.' : 'Rack no.'}</dt><dd className="txt">{allRacks.length ? allRacks.join(', ') : '—'}</dd></div>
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
            {openOn && (rackReady || item.opening_qty == null) && <button type="button" className="primary open-btn" onClick={() => onEntry(item.code, 'opening')}>◆ Opening stock</button>}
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

      {rackReady && (
        <>
          <h3 className="sub">Stock by rack</h3>
          {rackRows === null ? <div className="empty">Loading…</div> : !rackRows.length ? <div className="empty">No stock on any rack.</div> : (
            <div className="scroll hist">
              <table className="stack">
                <thead><tr><th>Rack</th><th>Barcodes</th><th className="num">In stock</th></tr></thead>
                <tbody>
                  {rackRows.map((r) => (
                    <tr key={r.rack_no || NO_RACK}>
                      <td data-l="Rack"><b>{r.rack_no || 'No rack number'}</b></td>
                      <td data-l="Barcodes">{Number(r.qty) > 0 ? (rackCodes[r.rack_no || NO_RACK] || []).join(', ') : ''}</td>
                      <td data-l="In stock" className={'num' + (Number(r.qty) < 0 ? ' low' : Number(r.qty) === 0 ? ' zero' : '')}>{fmt(r.qty)} {item.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {mv ? (
            <form className="slip" onSubmit={saveMove} noValidate>
              <div className="k">Move between racks</div>
              <div className="grid">
                <div className="f"><label htmlFor="mv_from">From rack <i>*</i></label>
                  <select id="mv_from" value={mv.from} onChange={(e) => setMv((p) => ({ ...p, from: e.target.value, barcode: '' }))}>
                    <option value="">Choose…</option>
                    {(rackRows || []).filter((r) => Number(r.qty) > 0).map((r) => <option key={r.rack_no || NO_RACK} value={r.rack_no || NO_RACK}>{rackName(r.rack_no)}: {fmt(r.qty)} {item.unit}</option>)}
                  </select></div>
                {mvCodes.length > 1 && (
                  <div className="f"><label htmlFor="mv_bc">Barcode <i>*</i></label>
                    <select id="mv_bc" value={mv.barcode} onChange={(e) => setMv((p) => ({ ...p, barcode: e.target.value }))}>
                      <option value="">Choose…</option>
                      {mvCodes.map((r) => <option key={r.barcode} value={r.barcode}>{r.barcode}{r.barcode === item.code ? ' (main)' : ''}: {fmt(r.qty)} {item.unit}</option>)}
                    </select></div>
                )}
                <div className="f"><label htmlFor="mv_to">To rack <i>*</i></label>
                  <Combo id="mv_to" free options={toOptions} text={mv.to} onText={(t) => setMv((p) => ({ ...p, to: t }))} placeholder="Type or pick a rack" /></div>
                <div className="f"><label htmlFor="mv_qty">Quantity <i>*</i></label>
                  <input id="mv_qty" type="number" min="1" step="any" inputMode="decimal" value={mv.qty} onChange={(e) => setMv((p) => ({ ...p, qty: e.target.value }))} />
                  {mvFrom && Number(mv.qty) > Number(mvFrom.qty) && <div className="note warn">Only {fmt(mvFrom.qty)} {item.unit}{bcRackReady ? ' of this barcode' : ''} on this rack.</div>}</div>
                <div className="f"><label htmlFor="mv_note">Remarks</label><input id="mv_note" value={mv.note} onChange={(e) => setMv((p) => ({ ...p, note: e.target.value }))} /></div>
              </div>
              {mvErr && <p className="err">{mvErr}</p>}
              <div className="acts">
                <button className="primary" disabled={mvBusy}>{mvBusy ? 'Moving…' : 'Move stock'}</button>
                <button type="button" onClick={() => setMv(null)}>Cancel</button>
              </div>
            </form>
          ) : (
            <div className="acts">
              <button type="button" disabled={!rackRows?.some((r) => Number(r.qty) > 0)}
                onClick={() => { const pos = (rackRows || []).filter((r) => Number(r.qty) > 0); setMvErr(''); setMv({ from: pos.length === 1 ? pos[0].rack_no || NO_RACK : '', barcode: '', to: '', qty: '', note: '' }); }}>
                ⇄ Move between racks
              </button>
            </div>
          )}
          {rackMoves.length > 0 && (
            <>
              <h3 className="sub">Rack moves <span className="count">{fmt(rackMoves.length)}</span></h3>
              <div className="scroll hist">
                <table className="stack">
                  <thead><tr><th>When</th>{bcRackReady && <th>Barcode</th>}<th>From</th><th>To</th><th className="num">Qty</th><th>Remarks</th><th>By</th>{isAdmin && <th />}</tr></thead>
                  <tbody>
                    {rackMoves.map((r) => (
                      <tr key={r.id} className={r.removed_at ? 'zero' : ''}>
                        <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(r.created_at)}</td>
                        {bcRackReady && <td data-l="Barcode">{r.barcode || item.code}</td>}
                        <td data-l="From">{r.from_rack || 'No rack number'}</td>
                        <td data-l="To">{r.to_rack}</td>
                        <td data-l="Qty" className="num">{r.removed_at ? <s>{fmt(r.qty)}</s> : fmt(r.qty)}</td>
                        <td data-l="Remarks">{r.note}{r.removed_at && <div className="note">Undone {when(r.removed_at)}: {r.remove_reason}</div>}</td>
                        <td data-l="By">{r.profiles?.full_name}</td>
                        {isAdmin && <td>{!r.removed_at && (undo?.id === r.id ? (
                          <form className="xadd" onSubmit={undoMove} noValidate>
                            <input autoFocus value={undo.reason} onChange={(e) => setUndo((p) => ({ ...p, reason: e.target.value }))} placeholder="Reason" aria-label="Reason for undoing this move" />
                            <button className="sm danger">Undo</button>
                            <button type="button" className="sm" onClick={() => setUndo(null)}>Cancel</button>
                          </form>
                        ) : <button type="button" className="sm" onClick={() => setUndo({ id: r.id, reason: '' })}>Undo</button>)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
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
            <thead><tr><th>When</th><th>Type</th><th>Barcode</th><th className="num">Qty</th><th className="num">Rate</th><th>Supplier / Issued to</th><th>Plant / Place</th><th>Invoice no.</th><th>Rack</th><th>By</th></tr></thead>
            <tbody>
              {hist.map((m) => (
                <tr key={m.id}>
                  <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                  <td data-l="Type"><span className={'pill ' + typePill(m)}>{typeLabel(m)}</span></td>
                  <td data-l="Barcode">{m.scanned_barcode || item.code}</td>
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
