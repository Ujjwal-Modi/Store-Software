'use client';

import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { CATEGORIES, UNITS, PLANTS, fmt, rs } from '@/lib/format';

export default function EntryForm({ code, mode, item, userId, onSaved, onCancel, onSwitchIn, designations = [], pendingIndents = [] }) {
  const isIn = mode === 'in';
  const [f, setF] = useState({
    name: '', unit: 'pcs', category: '', min_stock: '',
    qty: '', party: '', designation: '', plant: '', place: '', doc_no: '', rack_no: item?.rack_no || '', note: '',
    cost: item?.last_cost != null ? String(item.last_cost) : '', indent: '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  useEffect(() => { first.current?.focus(); }, [code, mode]);

  // Pending indents: this product first, then new-product indents, then the rest
  const mine = pendingIndents.filter((i) => i.code === code);
  const fresh = pendingIndents.filter((i) => !i.code);
  const others = pendingIndents.filter((i) => i.code && i.code !== code);
  const ind = pendingIndents.find((i) => String(i.id) === f.indent) || null;
  const wrongIndent = ind && ind.code && ind.code !== code;

  function pickIndent(e) {
    const v = e.target.value;
    const chosen = pendingIndents.find((i) => String(i.id) === v);
    setF((p) => ({
      ...p,
      indent: v,
      // New barcode + new-product indent: fill the item details from the indent
      name: !item && chosen && !p.name.trim() ? chosen.product_name : p.name,
      unit: !item && chosen && !chosen.code ? chosen.unit : p.unit,
      qty: chosen && !p.qty ? String(chosen.pending_qty) : p.qty,
      cost: chosen && !p.cost && chosen.last_cost != null ? String(chosen.last_cost) : p.cost,
    }));
  }

  if (!item && !isIn) {
    return (
      <div className="slip">
        <div className="k">Stock OUT entry</div>
        <h2>Unknown barcode</h2>
        <div className="code">Barcode {code}</div>
        <p className="err">This barcode has never been received, so it can&apos;t go out. Record a Stock IN for it first.</p>
        <div className="acts">
          <button type="button" className="primary in-btn" onClick={onSwitchIn}>Switch to Stock IN</button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    );
  }

  async function save(e) {
    e.preventDefault();
    setErr('');
    const qty = Number(f.qty);
    if (!item && !f.name.trim()) return setErr('Enter the item name.');
    if (!item && !f.category) return setErr('Choose a category.');
    if (!(qty > 0)) return setErr('Enter a quantity greater than zero.');
    if (!isIn && qty > Number(item.balance)) return setErr(`Only ${fmt(item.balance)} ${item.unit} in stock. You can't send out ${fmt(qty)}.`);
    const cost = f.cost.trim() === '' ? null : Number(f.cost);
    if (isIn && cost != null && !(cost >= 0)) return setErr('Cost per unit must be a number (0 or more).');
    if (isIn && wrongIndent) return setErr(`Indent ${ind.indent_no} is for ${ind.product_name}, not this barcode. Choose another indent or "No indent".`);
    if (!isIn && !f.plant) return setErr('Choose the plant name.');

    setBusy(true);
    const rack = f.rack_no.trim().toUpperCase() || null;
    let unit = item?.unit;
    let name = item?.name;
    if (!item) {
      unit = f.unit;
      name = f.name.trim();
      const { error } = await supabase.from('items').insert({
        code, name, unit, category: f.category, rack_no: rack, min_stock: Number(f.min_stock) || 0, created_by: userId,
      });
      if (error && error.code !== '23505') { setBusy(false); return setErr('Could not save the item: ' + error.message); }
    }
    const { error } = await supabase.from('movements').insert({
      code, type: mode, qty,
      party: f.party.trim() || null,
      designation: isIn ? null : f.designation.trim() || null,
      plant: isIn ? null : f.plant || null,
      place: isIn ? null : f.place.trim() || null,
      cost: isIn ? cost : null, // OUT is valued at the last purchase cost by the database
      indent_id: isIn && ind ? ind.id : null,
      doc_no: isIn ? f.doc_no.trim() || null : null,
      rack_no: isIn ? rack : item?.rack_no || null, // OUT keeps the item's rack quietly, for the rack filter
      note: f.note.trim() || null,
      created_by: userId,
    });
    setBusy(false);
    if (error) {
      if (/Not enough stock/.test(error.message)) return setErr(error.message + '. Someone may have just issued this item.');
      if (/Indent/.test(error.message)) return setErr(error.message + '. Choose another indent.');
      return setErr('Could not save: ' + error.message);
    }
    let tail = '';
    if (ind) {
      const left = Number(ind.pending_qty) - qty;
      tail = left === 0 ? ` · Indent ${ind.indent_no} completed` : left > 0 ? ` · Indent ${ind.indent_no}: ${fmt(left)} still pending` : ` · Indent ${ind.indent_no} moved to Error (${fmt(-left)} extra)`;
    }
    onSaved(`Saved: ${isIn ? 'IN' : 'OUT'} ${fmt(qty)} ${unit} of ${name}${tail}`);
  }

  const low = item && item.min_stock > 0 && Number(item.balance) <= Number(item.min_stock);

  return (
    <form className="slip" onSubmit={save} noValidate>
      <div className="k">{isIn ? 'Stock IN entry' : 'Stock OUT entry'}</div>
      {item ? (
        <>
          <h2>{item.name}</h2>
          <div className="code">Barcode {code}{item.category ? ' · ' + item.category : ''}{item.rack_no ? ' · Rack ' + item.rack_no : ''}</div>
          <div className="bal">
            <div><span className="k">In stock now</span><b className={low ? 'low' : ''}>{fmt(item.balance)} {item.unit}</b></div>
            <div><span className="k">Total received</span><b>{fmt(item.total_in)}</b></div>
            <div><span className="k">Total issued</span><b>{fmt(item.total_out)}</b></div>
            {item.last_cost != null && <div><span className="k">Last cost / unit</span><b>{rs(item.last_cost)}</b></div>}
          </div>
        </>
      ) : (
        <>
          <h2>New item</h2>
          <div className="code">Barcode {code} <span className="newtag">Not registered yet</span></div>
          <p className="note">Fill in the item details once. Next time this barcode is scanned they appear automatically.</p>
          <div className="grid">
            <div className="f full"><label htmlFor="i_name">Item name <i>*</i></label><input id="i_name" ref={first} value={f.name} onChange={set('name')} /></div>
            <div className="f"><label htmlFor="i_cat">Category <i>*</i></label>
              <select id="i_cat" value={f.category} onChange={set('category')}>
                <option value="">Choose…</option>
                {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select></div>
            <div className="f"><label htmlFor="i_unit">Unit</label>
              <select id="i_unit" value={f.unit} onChange={set('unit')}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
            <div className="f"><label htmlFor="i_min">Low-stock alert at</label><input id="i_min" type="number" min="0" inputMode="numeric" placeholder="Optional" value={f.min_stock} onChange={set('min_stock')} /></div>
          </div>
        </>
      )}

      <div className="grid">
        <div className="f"><label htmlFor="e_qty">Quantity <i>*</i></label>
          <input id="e_qty" ref={item ? first : null} className="big" type="number" min="1" step="any" inputMode="decimal" value={f.qty} onChange={set('qty')} /></div>
        {isIn ? (
          <>
            <div className="f"><label htmlFor="e_rack">Rack number</label><input id="e_rack" placeholder="e.g. R-12" value={f.rack_no} onChange={set('rack_no')} /></div>
            <div className="f"><label htmlFor="e_party">Received from (supplier)</label><input id="e_party" value={f.party} onChange={set('party')} /></div>
            <div className="f"><label htmlFor="e_doc">Invoice / GRN no.</label><input id="e_doc" value={f.doc_no} onChange={set('doc_no')} /></div>
            <div className="f"><label htmlFor="e_cost">Cost per unit (₹)</label>
              <input id="e_cost" type="number" min="0" step="any" inputMode="decimal" placeholder={item?.last_cost != null ? 'Last: ' + rs(item.last_cost) : 'e.g. 125.50'} value={f.cost} onChange={set('cost')} />
              {Number(f.qty) > 0 && Number(f.cost) > 0 && <div className="note">Value {rs(Number(f.qty) * Number(f.cost))}</div>}</div>
            <div className="f"><label htmlFor="e_ind">Indent</label>
              <select id="e_ind" value={f.indent} onChange={pickIndent}>
                <option value="">No indent</option>
                {mine.length > 0 && <optgroup label="For this product">{mine.map((i) => <option key={i.id} value={i.id}>{i.indent_no} - {i.product_name} ({fmt(i.pending_qty)} {i.unit} pending)</option>)}</optgroup>}
                {fresh.length > 0 && <optgroup label="New products">{fresh.map((i) => <option key={i.id} value={i.id}>{i.indent_no} - {i.product_name} ({fmt(i.pending_qty)} {i.unit} pending)</option>)}</optgroup>}
                {others.length > 0 && <optgroup label="Other products">{others.map((i) => <option key={i.id} value={i.id}>{i.indent_no} - {i.product_name} ({fmt(i.pending_qty)} {i.unit} pending)</option>)}</optgroup>}
              </select>
              {ind && !wrongIndent && Number(f.qty) > 0 && (
                <div className={'note' + (Number(f.qty) > Number(ind.pending_qty) ? ' warn' : '')}>
                  {Number(f.qty) === Number(ind.pending_qty) ? 'Indent will be completed.'
                    : Number(f.qty) < Number(ind.pending_qty) ? `${fmt(Number(ind.pending_qty) - Number(f.qty))} will stay pending on this indent.`
                    : `More than the ${fmt(ind.pending_qty)} pending. It will be saved and the indent moves to Error indents.`}
                </div>
              )}
              {wrongIndent && <div className="note warn">This indent is for {ind.product_name}, not this barcode.</div>}
            </div>
          </>
        ) : (
          <>
            <div className="f"><label htmlFor="e_party">Issued to (person name)</label><input id="e_party" value={f.party} onChange={set('party')} /></div>
            <div className="f"><label htmlFor="e_desig">Designation</label>
              <input id="e_desig" list="dl_desig" placeholder="e.g. Fitter, Supervisor" value={f.designation} onChange={set('designation')} />
              <datalist id="dl_desig">{designations.map((d) => <option key={d} value={d} />)}</datalist></div>
            <div className="f"><label htmlFor="e_plant">Plant name <i>*</i></label>
              <select id="e_plant" value={f.plant} onChange={set('plant')}>
                <option value="">Choose…</option>
                {PLANTS.map((p) => <option key={p}>{p}</option>)}
              </select></div>
            <div className="f"><label htmlFor="e_place">Place</label><input id="e_place" placeholder="e.g. Line 2, Packing hall" value={f.place} onChange={set('place')} /></div>
          </>
        )}
        <div className="f full"><label htmlFor="e_note">Remarks</label><input id="e_note" value={f.note} onChange={set('note')} /></div>
      </div>
      {err && <p className="err">{err}</p>}
      <div className="acts">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : `Save ${isIn ? 'IN' : 'OUT'} entry`}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
