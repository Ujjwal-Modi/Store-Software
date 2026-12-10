'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { CATEGORIES, fmt, rs, when, longDate, downloadCsv } from '@/lib/format';
import Combo from './Combo';

export default function Vendors({ vendors, vendorProducts, stock, loaded, ready, isAdmin, openId, setOpenId, say }) {
  const [q, setQ] = useState('');
  const [prod, setProd] = useState('');
  const [cat, setCat] = useState('');

  // Products / categories each vendor has supplied
  const byVendor = useMemo(() => {
    const m = {};
    for (const r of vendorProducts) (m[r.vendor_id] ||= []).push(r);
    return m;
  }, [vendorProducts]);

  // Product filter: only products that some vendor has supplied
  const prodOptions = useMemo(() => {
    const seen = new Map();
    for (const r of vendorProducts) {
      const s = seen.get(r.code) || { key: r.code, label: r.name, n: 0, sub: '' };
      s.n += 1;
      s.sub = `${r.code}${r.category ? ' · ' + r.category : ''} · ${s.n} vendor${s.n > 1 ? 's' : ''}`;
      seen.set(r.code, s);
    }
    return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [vendorProducts]);

  const ql = q.trim().toLowerCase();
  const list = vendors.filter((v) => {
    if (ql && ![v.name, v.contact_person, v.phone, v.email, v.gstin, v.address].some((x) => (x || '').toLowerCase().includes(ql))) return false;
    const ps = byVendor[v.id] || [];
    if (prod && !ps.some((p) => p.code === prod)) return false;
    if (cat && !ps.some((p) => p.category === cat)) return false;
    return true;
  });
  const prodRow = (v) => (prod ? (byVendor[v.id] || []).find((p) => p.code === prod) : null);
  const prodName = prodOptions.find((o) => o.key === prod)?.label;

  const current = openId ? vendors.find((v) => v.id === openId) : null;

  function exportCsv() {
    downloadCsv(`vendors-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Vendor', 'Contact person', 'Phone', 'Email', 'GSTIN', 'Address', 'Categories', 'Products', 'Stock IN entries', 'Total value', 'First stock IN', 'Last stock IN', ...(prod ? [`${prodName}: qty`, `${prodName}: last rate`] : []), 'Note'],
      ...list.map((v) => { const r = prodRow(v); return [v.name, v.contact_person, v.phone, v.email, v.gstin, v.address, v.categories, v.product_count, v.entries, v.total_value, v.first_in_at ? when(v.first_in_at) : '', v.last_in_at ? when(v.last_in_at) : '', ...(prod ? [r?.qty, r?.last_rate] : []), v.note]; }),
    ]);
  }

  if (!ready) {
    return (
      <section className="band"><div className="wrap">
        <div className="updnote">Database update needed for the vendor register: run <code>supabase/update-7-vendors.sql</code> in Supabase → SQL Editor, then reload this page.</div>
      </div></section>
    );
  }

  return (
    <section className="band">
      <div className="wrap">
        <div className="head">
          <h2>Vendors <span className="count">{fmt(list.length)} of {fmt(vendors.length)}</span></h2>
          <button type="button" onClick={exportCsv} disabled={!list.length}>Download CSV</button>
        </div>
        <div className="filters vfilters">
          <input type="search" placeholder="Search vendor name, contact, phone or GSTIN" aria-label="Search vendors" value={q} onChange={(e) => setQ(e.target.value)} />
          <Combo id="v_prod" ariaLabel="Filter by product" options={prodOptions} value={prod} onPick={(o) => setProd(o ? o.key : '')}
            placeholder="Filter by product (type to search)" emptyText="No vendor has supplied a product like that" />
          <select aria-label="Filter by category" value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">All categories</option>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>

        {current && <Details key={current.id} v={current} products={byVendor[current.id] || []} stock={stock} isAdmin={isAdmin} onClose={() => setOpenId(null)} say={say} />}

        {!loaded ? <div className="empty">Loading vendors…</div>
          : !vendors.length ? <div className="empty">No vendors yet. A vendor is added automatically the first time their name is entered on a <b>Stock IN</b>.</div>
          : !list.length ? <div className="empty">No vendors match these filters.</div>
          : (
            <div className="scroll">
              <table className="stack">
                <thead><tr><th>Vendor</th><th>Contact</th><th>Categories</th><th className="num">Products</th><th className="num">Stock IN</th><th className="num">Total value</th>{prod && <><th className="num">{prodName}: qty</th><th className="num">Last rate</th></>}<th>Last stock IN</th></tr></thead>
                <tbody>
                  {list.map((v) => { const r = prodRow(v); return (
                    <tr key={v.id} className={'click' + (openId === v.id ? ' sel' : '')} tabIndex={0}
                      onClick={() => { setOpenId(v.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                      onKeyDown={(e) => e.key === 'Enter' && setOpenId(v.id)}>
                      <td data-l="Vendor"><b>{v.name}</b>{v.gstin && <div className="note">GST {v.gstin}</div>}</td>
                      <td data-l="Contact">{v.contact_person}{v.phone && <div className="note">{v.phone}</div>}</td>
                      <td data-l="Categories">{v.categories}</td>
                      <td data-l="Products" className="num">{fmt(v.product_count)}</td>
                      <td data-l="Stock IN" className="num">{fmt(v.entries)}</td>
                      <td data-l="Total value" className="num">{rs(v.total_value)}</td>
                      {prod && <>
                        <td data-l="Qty supplied" className="num">{fmt(r?.qty)} {r?.unit}</td>
                        <td data-l="Last rate" className="num">{r?.last_rate != null ? rs(r.last_rate) : ''}</td>
                      </>}
                      <td data-l="Last stock IN" style={{ whiteSpace: 'nowrap' }}>{v.last_in_at ? when(v.last_in_at) : '—'}</td>
                    </tr>
                  ); })}
                </tbody>
              </table>
            </div>
          )}
      </div>
    </section>
  );
}

function Details({ v, products, isAdmin, onClose, say }) {
  const [ins, setIns] = useState(null);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    supabase.from('movements')
      .select('id, code, qty, cost, doc_no, rack_no, note, created_at, items(name, unit, category), indents(indent_no), profiles(full_name)')
      .eq('vendor_id', v.id).eq('type', 'in').order('created_at', { ascending: false }).limit(2000)
      .then(({ data, error }) => {
        if (!live) return;
        if (error) { say('Could not load stock IN entries: ' + error.message, true); setIns([]); return; }
        setIns(data);
      });
    return () => { live = false; };
  }, [v.id, v.entries, say]);

  const prods = [...products].sort((a, b) => new Date(b.last_in_at) - new Date(a.last_in_at));
  const set = (k) => (e) => setEdit((p) => ({ ...p, [k]: e.target.value }));

  async function save(e) {
    e.preventDefault();
    if (!edit.name.trim()) return say('Vendor name can’t be empty.', true);
    setBusy(true);
    const t = (x) => x.trim() || null;
    const { error } = await supabase.from('vendors').update({
      name: edit.name.trim(), contact_person: t(edit.contact_person), phone: t(edit.phone), email: t(edit.email),
      gstin: t(edit.gstin)?.toUpperCase() || null, address: t(edit.address), note: t(edit.note),
    }).eq('id', v.id);
    setBusy(false);
    if (error) return say(error.code === '23505' ? 'Another vendor already has that name.' : 'Could not update: ' + error.message, true);
    say('Vendor details updated');
    setEdit(null);
  }

  function exportCsv() {
    downloadCsv(`vendor-${v.name.replace(/[^\w]+/g, '-')}.csv`, [
      ['Vendor', v.name], ['Contact person', v.contact_person || ''], ['Phone', v.phone || ''], ['Email', v.email || ''], ['GSTIN', v.gstin || ''], ['Address', v.address || ''], [],
      ['PRODUCTS'],
      ['Item', 'Barcode', 'Category', 'Unit', 'Stock IN entries', 'Qty supplied', 'Value', 'Last rate', 'Last stock IN'],
      ...prods.map((p) => [p.name, p.code, p.category, p.unit, p.entries, p.qty, p.value, p.last_rate, when(p.last_in_at)]),
      [],
      ['STOCK IN ENTRIES'],
      ['Date time', 'Item', 'Barcode', 'Qty', 'Unit', 'Rate', 'Value', 'Invoice / GRN no.', 'Indent no.', 'Rack no.', 'Remarks', 'Entered by'],
      ...(ins || []).map((m) => [when(m.created_at), m.items?.name, m.code, m.qty, m.items?.unit, m.cost, m.cost != null ? Number(m.qty) * Number(m.cost) : '', m.doc_no, m.indents?.indent_no, m.rack_no, m.note, m.profiles?.full_name]),
    ]);
  }

  return (
    <div className="details">
      <div className="details-top">
        <div>
          <div className="k">Vendor details</div>
          <h2>{v.name}</h2>
          <div className="code">Registered {longDate(v.created_at)}{v.created_by_name ? ' by ' + v.created_by_name : ''}</div>
        </div>
        <button type="button" className="sm" onClick={onClose} aria-label="Close details">✕ Close</button>
      </div>

      {edit ? (
        <form onSubmit={save} noValidate>
          <div className="grid">
            <div className="f full"><label htmlFor="v_name">Vendor name</label><input id="v_name" value={edit.name} onChange={set('name')} /></div>
            <div className="f"><label htmlFor="v_cp">Contact person</label><input id="v_cp" value={edit.contact_person} onChange={set('contact_person')} /></div>
            <div className="f"><label htmlFor="v_ph">Phone</label><input id="v_ph" type="tel" inputMode="tel" value={edit.phone} onChange={set('phone')} /></div>
            <div className="f"><label htmlFor="v_em">Email</label><input id="v_em" type="email" value={edit.email} onChange={set('email')} /></div>
            <div className="f"><label htmlFor="v_gst">GSTIN</label><input id="v_gst" value={edit.gstin} onChange={set('gstin')} /></div>
            <div className="f full"><label htmlFor="v_ad">Address</label><input id="v_ad" value={edit.address} onChange={set('address')} /></div>
            <div className="f full"><label htmlFor="v_nt">Note</label><input id="v_nt" value={edit.note} onChange={set('note')} /></div>
          </div>
          <div className="acts">
            <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
            <button type="button" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <dl className="facts">
            <div><dt>Contact person</dt><dd className="txt">{v.contact_person || '—'}</dd></div>
            <div><dt>Phone</dt><dd className="txt">{v.phone ? <a href={'tel:' + v.phone}>{v.phone}</a> : '—'}</dd></div>
            <div><dt>Email</dt><dd className="txt">{v.email ? <a href={'mailto:' + v.email}>{v.email}</a> : '—'}</dd></div>
            <div><dt>GSTIN</dt><dd className="txt">{v.gstin || '—'}</dd></div>
            <div><dt>Address</dt><dd className="txt">{v.address || '—'}</dd></div>
            <div><dt>Categories</dt><dd className="txt">{v.categories || '—'}</dd></div>
            <div><dt>Products</dt><dd>{fmt(v.product_count)}</dd></div>
            <div><dt>Stock IN entries</dt><dd>{fmt(v.entries)}</dd></div>
            <div><dt>Total value</dt><dd>{rs(v.total_value)}</dd></div>
            <div><dt>First stock IN</dt><dd className="txt">{v.first_in_at ? when(v.first_in_at) : '—'}</dd></div>
            <div><dt>Last stock IN</dt><dd className="txt">{v.last_in_at ? when(v.last_in_at) : '—'}</dd></div>
          </dl>
          {v.note && <p className="note">Note: {v.note}</p>}
          <div className="acts">
            {isAdmin && <button type="button" className="primary" onClick={() => setEdit({ name: v.name, contact_person: v.contact_person || '', phone: v.phone || '', email: v.email || '', gstin: v.gstin || '', address: v.address || '', note: v.note || '' })}>Edit details</button>}
            <button type="button" onClick={exportCsv} disabled={!ins}>Download details (CSV)</button>
          </div>
        </>
      )}

      <h3 className="sub">Products from this vendor</h3>
      {!prods.length ? <div className="empty">No products received from this vendor yet.</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>Item</th><th>Category</th><th className="num">Times</th><th className="num">Qty supplied</th><th className="num">Value</th><th className="num">Last rate</th><th>Last stock IN</th></tr></thead>
            <tbody>
              {prods.map((p) => (
                <tr key={p.code}>
                  <td data-l="Item"><b>{p.name}</b><div className="note">Barcode {p.code}</div></td>
                  <td data-l="Category">{p.category}</td>
                  <td data-l="Times" className="num">{fmt(p.entries)}</td>
                  <td data-l="Qty supplied" className="num">{fmt(p.qty)} {p.unit}</td>
                  <td data-l="Value" className="num">{rs(p.value)}</td>
                  <td data-l="Last rate" className="num">{p.last_rate != null ? rs(p.last_rate) : ''}</td>
                  <td data-l="Last stock IN" style={{ whiteSpace: 'nowrap' }}>{when(p.last_in_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="sub">Stock IN from this vendor</h3>
      {ins === null ? <div className="empty">Loading…</div> : !ins.length ? <div className="empty">No stock IN entries yet.</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>When</th><th>Item</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Value</th><th>Invoice / Indent</th><th>Rack</th><th>Remarks</th><th>By</th></tr></thead>
            <tbody>
              {ins.map((m) => (
                <tr key={m.id}>
                  <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                  <td data-l="Item">{m.items?.name || m.code}</td>
                  <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                  <td data-l="Rate" className="num">{m.cost != null ? rs(m.cost) : ''}</td>
                  <td data-l="Value" className="num">{m.cost != null ? rs(Number(m.qty) * Number(m.cost)) : ''}</td>
                  <td data-l="Invoice / Indent">{m.doc_no}{m.indents?.indent_no && <div className="note">Indent {m.indents.indent_no}</div>}</td>
                  <td data-l="Rack">{m.rack_no}</td>
                  <td data-l="Remarks">{m.note}</td>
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
