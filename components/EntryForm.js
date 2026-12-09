'use client';

import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { UNITS, fmt } from '@/lib/format';

export default function EntryForm({ code, mode, item, userId, onSaved, onCancel, onSwitchIn }) {
  const isIn = mode === 'in';
  const [f, setF] = useState({ name: '', unit: 'pcs', category: '', min_stock: '', qty: '', party: '', vehicle: '', doc_no: '', batch: '', note: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  useEffect(() => { first.current?.focus(); }, [code, mode]);

  if (!item && !isIn) {
    return (
      <div className="slip">
        <div className="k">Stock OUT entry</div>
        <h2>Unknown barcode</h2>
        <div className="code">Barcode {code}</div>
        <p className="err">This barcode has never been received, so it can&apos;t go out. Record a Stock IN for it first.</p>
        <div className="acts">
          <button type="button" className="primary" style={{ background: 'var(--in)' }} onClick={onSwitchIn}>Switch to Stock IN</button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    );
  }

  async function save(e) {
    e.preventDefault();
    setErr('');
    const qty = Number(f.qty);
    if (!(qty > 0)) return setErr('Enter a quantity greater than zero.');
    if (!item && !f.name.trim()) return setErr('Enter the item name.');
    if (!isIn && qty > Number(item.balance)) return setErr(`Only ${fmt(item.balance)} ${item.unit} in stock. You can't send out ${fmt(qty)}.`);

    setBusy(true);
    let unit = item?.unit;
    let name = item?.name;
    if (!item) {
      unit = f.unit;
      name = f.name.trim();
      const { error } = await supabase.from('items').insert({
        code, name, unit, category: f.category.trim() || null, min_stock: Number(f.min_stock) || 0, created_by: userId,
      });
      if (error && error.code !== '23505') { setBusy(false); return setErr('Could not save the item: ' + error.message); }
    }
    const { error } = await supabase.from('movements').insert({
      code, type: mode, qty,
      party: f.party.trim() || null,
      vehicle: f.vehicle.trim().toUpperCase() || null,
      doc_no: f.doc_no.trim() || null,
      batch: f.batch.trim() || null,
      note: f.note.trim() || null,
      created_by: userId,
    });
    setBusy(false);
    if (error) {
      return setErr(/Not enough stock/.test(error.message) ? error.message + '. Someone may have just dispatched this item.' : 'Could not save: ' + error.message);
    }
    onSaved(`Saved: ${isIn ? 'IN' : 'OUT'} ${fmt(qty)} ${unit} of ${name}. Ready for the next scan.`);
  }

  const low = item && item.min_stock > 0 && Number(item.balance) <= Number(item.min_stock);

  return (
    <form className="slip" onSubmit={save} noValidate>
      <div className="k">{isIn ? 'Stock IN entry' : 'Stock OUT entry'}</div>
      {item ? (
        <>
          <h2>{item.name}</h2>
          <div className="code">Barcode {code}{item.category ? ' · ' + item.category : ''}</div>
          <div className="bal">
            <div><span className="k">In stock now</span><b className={low ? 'low' : ''}>{fmt(item.balance)} {item.unit}</b></div>
            <div><span className="k">Total received</span><b>{fmt(item.total_in)}</b></div>
            <div><span className="k">Total dispatched</span><b>{fmt(item.total_out)}</b></div>
          </div>
        </>
      ) : (
        <>
          <h2>New item</h2>
          <div className="code">Barcode {code} <span className="newtag">Not registered yet</span></div>
          <p className="note">Fill in the item details once. Next time this barcode is scanned they appear automatically.</p>
          <div className="grid">
            <div className="f full"><label htmlFor="i_name">Item name <i>*</i></label><input id="i_name" ref={first} value={f.name} onChange={set('name')} /></div>
            <div className="f"><label htmlFor="i_unit">Unit</label>
              <select id="i_unit" value={f.unit} onChange={set('unit')}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
            <div className="f"><label htmlFor="i_cat">Category</label><input id="i_cat" placeholder="e.g. Finished goods" value={f.category} onChange={set('category')} /></div>
            <div className="f"><label htmlFor="i_min">Low-stock alert at</label><input id="i_min" type="number" min="0" inputMode="numeric" placeholder="Optional" value={f.min_stock} onChange={set('min_stock')} /></div>
          </div>
        </>
      )}

      <div className="grid">
        <div className="f"><label htmlFor="e_qty">Quantity <i>*</i></label>
          <input id="e_qty" ref={item ? first : null} className="big" type="number" min="1" step="any" inputMode="decimal" value={f.qty} onChange={set('qty')} /></div>
        <div className="f"><label htmlFor="e_party">{isIn ? 'Received from (supplier)' : 'Sent to (party / destination)'}</label><input id="e_party" value={f.party} onChange={set('party')} /></div>
        <div className="f"><label htmlFor="e_veh">Vehicle number</label><input id="e_veh" placeholder="e.g. UP65 AB 1234" value={f.vehicle} onChange={set('vehicle')} /></div>
        <div className="f"><label htmlFor="e_doc">{isIn ? 'Invoice / GRN no.' : 'Challan / invoice no.'}</label><input id="e_doc" value={f.doc_no} onChange={set('doc_no')} /></div>
        <div className="f"><label htmlFor="e_batch">Batch / lot</label><input id="e_batch" value={f.batch} onChange={set('batch')} /></div>
        <div className="f"><label htmlFor="e_note">Remarks</label><input id="e_note" value={f.note} onChange={set('note')} /></div>
      </div>
      {err && <p className="err">{err}</p>}
      <div className="acts">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : `Save ${isIn ? 'IN' : 'OUT'} entry`}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
