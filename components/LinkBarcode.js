'use client';

import { useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fmt } from '@/lib/format';
import Combo from './Combo';

// A scanned barcode that is not registered: a new product, or another barcode of a product already in the register
export default function LinkBarcode({ barcode, stock, say, onNew, onLinked, onCancel }) {
  const [linking, setLinking] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const options = useMemo(() => stock.map((i) => ({
    key: i.code,
    label: i.name,
    sub: `${i.code}${i.product_code ? ' · Code ' + i.product_code : ''}${i.rack_no ? ' · Rack ' + i.rack_no : ''} · Balance ${fmt(i.balance)} ${i.unit || ''}`,
    search: [i.category, i.product_code].filter(Boolean).join(' '),
    exact: [i.code],
  })), [stock]);
  const item = stock.find((i) => i.code === code);

  async function link(e) {
    e.preventDefault();
    if (!item) { setErr('Choose the product'); return; }
    setBusy(true);
    setErr('');
    const { error } = await supabase.from('item_barcodes').insert({ barcode, code: item.code });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    say(`Barcode ${barcode} linked to ${item.name}`);
    onLinked(item.code);
  }

  return (
    <form className="slip" onSubmit={link} noValidate>
      <div className="k">Barcode not registered</div>
      <h2>{barcode}</h2>
      {!linking ? (
        <div className="acts">
          <button type="button" className="primary" onClick={onNew}>New product</button>
          <button type="button" className="primary" onClick={() => setLinking(true)}>Another barcode of an existing product</button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      ) : (
        <>
          <div className="grid">
            <div className="f full">
              <label htmlFor="lb_item">Existing product <i>*</i></label>
              <Combo id="lb_item" options={options} value={code} onPick={(o) => { setCode(o ? o.key : ''); setErr(''); }}
                placeholder="Type product name or barcode" emptyText="No product found" ariaLabel="Existing product" />
            </div>
          </div>
          {err && <p className="err" role="alert">{err}</p>}
          <div className="acts">
            <button className="primary" disabled={busy || !item}>{busy ? 'Linking…' : 'Link and continue'}</button>
            <button type="button" onClick={() => { setLinking(false); setCode(''); setErr(''); }}>Back</button>
            <button type="button" onClick={onCancel}>Cancel</button>
          </div>
        </>
      )}
    </form>
  );
}
