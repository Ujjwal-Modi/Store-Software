'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fmt, rs, when, longDate, downloadCsv } from '@/lib/format';

const status = (g) => {
  if (Number(g.in_qty) <= 0) return { k: 'none', label: 'No stock IN yet', cls: 'st-none' };
  if (Number(g.in_qty) >= Number(g.out_qty)) return { k: 'full', label: 'Fully received back', cls: 'st-full' };
  return { k: 'part', label: 'Partly received back', cls: 'st-part' };
};

export default function GatePasses({ gatePasses, gpLines, loaded, ready, openId, setOpenId, onPdf, onReceive, say }) {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('all');

  // Product names on each gate pass, for search
  const names = useMemo(() => {
    const m = {};
    for (const l of gpLines) (m[l.gate_pass_id] ||= []).push(l.name, l.code);
    return m;
  }, [gpLines]);

  const ql = q.trim().toLowerCase();
  const list = gatePasses.filter((g) => {
    if (ql && ![g.gp_no, g.issued_to, g.plants, g.places, g.note, g.created_by_name, ...(names[g.id] || [])].some((v) => (v || '').toLowerCase().includes(ql))) return false;
    const s = status(g).k;
    if (show === 'with') return Number(g.in_entries) > 0;
    if (show !== 'all') return s === show;
    return true;
  });

  const current = openId ? gatePasses.find((g) => g.id === openId) : null;
  const totalValue = list.reduce((a, g) => a + Number(g.out_value || 0), 0);

  function exportCsv() {
    downloadCsv(`gate-passes-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Gate pass no.', 'Created on', 'Created by', 'Issued to', 'Plant', 'Place', 'Products', 'Qty out', 'Value out', 'Qty received back', 'Status', 'Stock IN entries', 'Last stock IN', 'Note'],
      ...list.map((g) => [g.gp_no, when(g.created_at), g.created_by_name, g.issued_to, g.plants, g.places, g.item_count, g.out_qty, g.out_value, g.in_qty, status(g).label, g.in_entries, g.last_in_at ? when(g.last_in_at) : '', g.note]),
    ]);
  }

  if (!ready) {
    return (
      <section className="band"><div className="wrap">
        <div className="updnote">Database update needed for the Gate passes screen: run <code>supabase/update-6-gatepass-stock-in.sql</code> in Supabase → SQL Editor, then reload this page.</div>
      </div></section>
    );
  }

  return (
    <section className="band">
      <div className="wrap">
        <div className="head">
          <h2>Gate passes <span className="count">{fmt(list.length)} of {fmt(gatePasses.length)} · value {rs(totalValue)}</span></h2>
          <button type="button" onClick={exportCsv} disabled={!list.length}>Download CSV</button>
        </div>
        <div className="filters gpfilters">
          <input type="search" placeholder="Search gate pass no., product, person, plant or place" aria-label="Search gate passes" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Stock IN filter" value={show} onChange={(e) => setShow(e.target.value)}>
            <option value="all">All gate passes</option>
            <option value="with">With stock IN</option>
            <option value="none">No stock IN yet</option>
            <option value="part">Partly received back</option>
            <option value="full">Fully received back</option>
          </select>
        </div>

        {current && <Details key={current.id} gp={current} onClose={() => setOpenId(null)} onPdf={onPdf} onReceive={onReceive} say={say} />}

        {!loaded ? <div className="empty">Loading gate passes…</div>
          : !gatePasses.length ? <div className="empty">No gate passes yet. Make one from the Movement log under <b>Stock entry</b>: tick the stock OUT entries, then <b>Create gate pass</b>.</div>
          : !list.length ? <div className="empty">No gate passes match these filters.</div>
          : (
            <div className="scroll">
              <table className="stack">
                <thead><tr><th>Gate pass</th><th>Created</th><th>Issued to</th><th>Plant / Place</th><th className="num">Products</th><th className="num">Qty out</th><th className="num">Value</th><th>Stock IN</th></tr></thead>
                <tbody>
                  {list.map((g) => { const st = status(g); return (
                    <tr key={g.id} className={'click' + (openId === g.id ? ' sel' : '')} tabIndex={0}
                      onClick={() => { setOpenId(g.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                      onKeyDown={(e) => e.key === 'Enter' && setOpenId(g.id)}>
                      <td data-l="Gate pass"><b>{g.gp_no}</b>{g.note && <div className="note">{g.note}</div>}</td>
                      <td data-l="Created" style={{ whiteSpace: 'nowrap' }}>{when(g.created_at)}<div className="note">{g.created_by_name}</div></td>
                      <td data-l="Issued to">{g.issued_to}</td>
                      <td data-l="Plant / Place">{g.plants}{g.places && <div className="note">{g.places}</div>}</td>
                      <td data-l="Products" className="num">{fmt(g.item_count)}</td>
                      <td data-l="Qty out" className="num">{fmt(g.out_qty)}</td>
                      <td data-l="Value" className="num">{rs(g.out_value)}</td>
                      <td data-l="Stock IN">
                        <span className={'gpst ' + st.cls}>{st.label}</span>
                        {Number(g.in_entries) > 0 && <div className="note">{fmt(g.in_qty)} back · last {when(g.last_in_at)}</div>}
                      </td>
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

function Details({ gp, onClose, onPdf, onReceive, say }) {
  const [outs, setOuts] = useState(null);
  const [ins, setIns] = useState(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      supabase.from('gate_pass_items')
        .select('movement_id, movements(id, code, qty, cost, party, designation, plant, place, note, created_at, items(name, unit), profiles(full_name))')
        .eq('gate_pass_id', gp.id),
      supabase.from('movements')
        .select('id, code, qty, cost, party, doc_no, rack_no, note, created_at, items(name, unit), profiles(full_name)')
        .eq('gate_pass_id', gp.id).eq('type', 'in').order('created_at'),
    ]).then(([o, i]) => {
      if (!live) return;
      if (o.error || i.error) { say('Could not load the gate pass: ' + (o.error || i.error).message, true); setOuts([]); setIns([]); return; }
      setOuts(o.data.map((r) => r.movements).filter(Boolean).sort((a, b) => new Date(a.created_at) - new Date(b.created_at)));
      setIns(i.data);
    });
    return () => { live = false; };
  }, [gp.id, gp.in_entries, gp.item_count, say]);

  // Received-back quantity shared out over the OUT lines of the same product, oldest first
  const rows = useMemo(() => {
    if (!outs || !ins) return [];
    const back = {};
    for (const m of ins) back[m.code] = (back[m.code] || 0) + Number(m.qty);
    return outs.map((m) => {
      const b = Math.min(Number(m.qty), back[m.code] || 0);
      back[m.code] = (back[m.code] || 0) - b;
      return { ...m, back: b, left: Number(m.qty) - b };
    });
  }, [outs, ins]);

  function exportCsv() {
    downloadCsv(`${gp.gp_no}-details.csv`, [
      ['Gate pass no.', gp.gp_no], ['Created on', when(gp.created_at)], ['Created by', gp.created_by_name], ['Note', gp.note || ''], [],
      ['ITEMS'],
      ['Item', 'Barcode', 'Qty out', 'Unit', 'Rate', 'Value', 'Issued to', 'Designation', 'Plant', 'Place', 'Remarks', 'OUT entry time', 'Entered by', 'Received back', 'Still out'],
      ...rows.map((m) => [m.items?.name, m.code, m.qty, m.items?.unit, m.cost, m.cost != null ? Number(m.qty) * Number(m.cost) : '', m.party, m.designation, m.plant, m.place, m.note, when(m.created_at), m.profiles?.full_name, m.back, m.left]),
      [],
      ['STOCK IN ON THIS GATE PASS'],
      ['Date time', 'Item', 'Barcode', 'Qty', 'Unit', 'Returned by', 'Invoice / GRN no.', 'Rack no.', 'Remarks', 'Entered by'],
      ...(ins || []).map((m) => [when(m.created_at), m.items?.name, m.code, m.qty, m.items?.unit, m.party, m.doc_no, m.rack_no, m.note, m.profiles?.full_name]),
    ]);
  }

  const st = status(gp);

  return (
    <div className="details">
      <div className="details-top">
        <div>
          <div className="k">Gate pass details</div>
          <h2>{gp.gp_no}</h2>
          <div className="code">Created {when(gp.created_at)}{gp.created_by_name ? ' by ' + gp.created_by_name : ''} · <span className={'gpst ' + st.cls}>{st.label}</span></div>
        </div>
        <button type="button" className="sm" onClick={onClose} aria-label="Close details">✕ Close</button>
      </div>

      <dl className="facts">
        <div><dt>Created on</dt><dd>{longDate(gp.created_at)}</dd></div>
        <div><dt>Created by</dt><dd>{gp.created_by_name || '—'}</dd></div>
        <div><dt>Issued to</dt><dd>{gp.issued_to || '—'}</dd></div>
        <div><dt>Plant</dt><dd>{gp.plants || '—'}</dd></div>
        <div><dt>Place</dt><dd>{gp.places || '—'}</dd></div>
        <div><dt>Products</dt><dd>{fmt(gp.item_count)}</dd></div>
        <div><dt>Qty out</dt><dd>{fmt(gp.out_qty)}</dd></div>
        <div><dt>Value</dt><dd>{rs(gp.out_value)}</dd></div>
        <div><dt>Received back</dt><dd>{fmt(gp.in_qty)}</dd></div>
        <div><dt>Last stock IN</dt><dd>{gp.last_in_at ? when(gp.last_in_at) : '—'}</dd></div>
      </dl>
      {gp.note && <p className="note">Note: {gp.note}</p>}
      <div className="acts">
        <button type="button" className="primary" onClick={() => onPdf(gp.id, 'slip')}>🖨 Print gate pass (3-inch)</button>
        <button type="button" onClick={() => onPdf(gp.id)}>Download gate pass (PDF)</button>
        <button type="button" onClick={exportCsv} disabled={!outs}>Download details (CSV)</button>
      </div>

      <h3 className="sub">Items on this gate pass</h3>
      {outs === null ? <div className="empty">Loading items…</div> : !rows.length ? <div className="empty">No items on this gate pass.</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>Item</th><th className="num">Qty out</th><th className="num">Rate</th><th className="num">Value</th><th>Issued to</th><th>Plant / Place</th><th>OUT entry</th><th className="num">Back</th><th className="num">Still out</th><th /></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td data-l="Item"><b>{m.items?.name || m.code}</b><div className="note">Barcode {m.code}</div>{m.note && <div className="note">{m.note}</div>}</td>
                  <td data-l="Qty out" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                  <td data-l="Rate" className="num">{m.cost != null ? rs(m.cost) : ''}</td>
                  <td data-l="Value" className="num">{m.cost != null ? rs(Number(m.qty) * Number(m.cost)) : ''}</td>
                  <td data-l="Issued to">{m.party}{m.designation && <div className="note">{m.designation}</div>}</td>
                  <td data-l="Plant / Place">{m.plant}{m.place && <div className="note">{m.place}</div>}</td>
                  <td data-l="OUT entry" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}<div className="note">{m.profiles?.full_name}</div></td>
                  <td data-l="Back" className="num">{fmt(m.back)}</td>
                  <td data-l="Still out" className={'num' + (m.left > 0 ? ' warn' : '')}>{fmt(m.left)}</td>
                  <td>{m.left > 0 && <button type="button" className="sm" onClick={() => onReceive(m.code, gp.id)}>▼ Receive back</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="sub">Stock IN on this gate pass</h3>
      {ins === null ? <div className="empty">Loading…</div> : !ins.length ? <div className="empty">No stock IN on this gate pass yet.</div> : (
        <div className="scroll hist">
          <table className="stack">
            <thead><tr><th>When</th><th>Item</th><th className="num">Qty</th><th>Returned by</th><th>Invoice / GRN no.</th><th>Rack</th><th>Remarks</th><th>Entered by</th></tr></thead>
            <tbody>
              {ins.map((m) => (
                <tr key={m.id}>
                  <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                  <td data-l="Item">{m.items?.name || m.code}</td>
                  <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                  <td data-l="Returned by">{m.party}</td>
                  <td data-l="Invoice / GRN no.">{m.doc_no}</td>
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
