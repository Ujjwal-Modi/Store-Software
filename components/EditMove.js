'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { PLANTS, fmt, rs, when, typeLabel, typePill } from '@/lib/format';
import Combo from './Combo';

const LABELS = {
  qty: 'Quantity', cost: 'Cost per unit', party: 'Vendor / Issued to', designation: 'Designation',
  plant: 'Plant', place: 'Place', doc_no: 'Invoice / GRN no.', rack_no: 'Rack', note: 'Remarks',
};
const DAY = 24 * 60 * 60 * 1000;
const show = (k, v) => (v == null || v === '' ? '—' : k === 'cost' ? rs(v) : k === 'qty' ? fmt(v) : String(v));

// Who may edit an entry: admins any entry; staff their own entries for 24 hours after saving
export function canEditMove(m, isAdmin, userId) {
  return isAdmin || (m.created_by === userId && Date.now() - new Date(m.created_at).getTime() < DAY);
}

export default function EditMove({ move: m, isAdmin, userId, onClose, onDone, racks = [], gpNo = {} }) {
  const isOut = m.type === 'out';
  const isRet = m.type === 'in' && !!m.gate_pass_id;
  const canEdit = canEditMove(m, isAdmin, userId);
  const start = {
    qty: m.qty ?? '', cost: m.cost ?? '', party: m.party || '', designation: m.designation || '',
    plant: m.plant || '', place: m.place || '', doc_no: m.doc_no || '', rack_no: m.rack_no || '', note: m.note || '',
  };
  const [f, setF] = useState(start);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [hist, setHist] = useState(null);
  const [people, setPeople] = useState([]);
  const [places, setPlaces] = useState([]);
  const [vendors, setVendors] = useState([]);
  const reasonRef = useRef(null);

  // Which fields this entry has, and which this user may change
  const fields = [
    ...(isAdmin ? ['qty'] : []),
    ...(isAdmin && !isOut && !isRet ? ['cost'] : []),
    ...(!isRet ? ['party'] : []),
    ...(isOut ? ['designation', 'plant', 'place'] : []),
    'doc_no', 'rack_no', 'note',
  ];

  useEffect(() => {
    supabase.from('movement_edits').select('id, action, changes, reason, edited_at, profiles(full_name)')
      .eq('movement_id', m.id).order('edited_at', { ascending: false })
      .then(({ data }) => setHist(data || []));
    if (!canEdit) return;
    if (isOut) {
      supabase.from('people').select('id, name, designation').order('name').limit(2000).then(({ data }) => setPeople(data || []));
      supabase.from('places').select('id, name').order('name').limit(2000).then(({ data }) => setPlaces(data || []));
    } else if (!isRet) {
      supabase.from('vendors').select('id, name').order('name').limit(2000).then(({ data }) => setVendors(data || []));
    }
  }, [m.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const personOptions = useMemo(() => people.map((p) => ({ key: p.id, label: p.name, sub: p.designation || '', search: p.designation || '' })), [people]);
  const placeOptions = useMemo(() => places.map((p) => ({ key: p.id, label: p.name })), [places]);
  const vendorOptions = useMemo(() => vendors.map((v) => ({ key: v.id, label: v.name })), [vendors]);
  const rackOptions = useMemo(() => racks.map((r) => ({ key: r, label: r })), [racks]);

  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const setT = (k) => (t) => setF((p) => ({ ...p, [k]: t }));
  function partyText(t) {
    setF((p) => {
      const hit = isOut && people.find((x) => x.name.toLowerCase() === t.trim().toLowerCase());
      return hit && hit.designation ? { ...p, party: t, designation: hit.designation } : { ...p, party: t };
    });
  }

  // Only the fields that really changed are sent
  function changes() {
    const out = {};
    for (const k of fields) {
      const a = String(start[k] ?? '').trim();
      const b = String(f[k] ?? '').trim();
      if (k === 'qty' || k === 'cost') { if (b !== '' && Number(a) === Number(b)) continue; }
      if (a !== b) out[k] = k === 'qty' || k === 'cost' ? (b === '' ? null : Number(b)) : b;
    }
    return out;
  }

  async function save(e) {
    e.preventDefault();
    setErr('');
    const ch = changes();
    if (!Object.keys(ch).length) return setErr('Nothing changed.');
    if ('qty' in ch && !(ch.qty > 0)) return setErr('Quantity must be more than 0.');
    if ('cost' in ch && !(ch.cost > 0)) return setErr('Cost per unit must be more than 0.');
    if (reason.trim().length < 3) { reasonRef.current?.focus(); return setErr('Enter the reason for the change.'); }
    setBusy(true);
    const { error } = await supabase.rpc('edit_movement', { p_id: m.id, p_changes: ch, p_reason: reason.trim() });
    setBusy(false);
    if (error) return setErr(error.message);
    onDone('Entry updated.');
  }

  async function remove() {
    setErr('');
    if (reason.trim().length < 3) { reasonRef.current?.focus(); return setErr('Enter the reason for removing this entry.'); }
    if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 4000); return; }
    setBusy(true);
    const { error } = await supabase.rpc('remove_movement', { p_id: m.id, p_reason: reason.trim() });
    setBusy(false);
    if (error) return setErr('Could not remove that entry: ' + error.message);
    onDone('Entry removed. Stock recalculated.');
  }

  const unit = m.items?.unit || '';
  // Entry details shown at the top: everything for a read-only entry, only what can't be changed here when editing
  const gpl = Array.isArray(m.gate_pass_items) ? m.gate_pass_items[0] : m.gate_pass_items;
  const value = m.cost != null && m.qty != null ? Number(m.qty) * Number(m.cost) : null;
  const facts = [
    ['Barcode', m.scanned_barcode || m.code],
    ['qty', 'Quantity', m.qty != null ? `${fmt(m.qty)} ${unit}`.trim() : ''],
    ['cost', 'Cost per unit', m.cost != null ? rs(m.cost) : ''],
    ['Value', value != null ? rs(value) : ''],
    ['party', isOut ? 'Issued to' : 'Vendor', m.party],
    ['designation', 'Designation', m.designation],
    ['plant', 'Plant', m.plant],
    ['place', 'Place', m.place],
    ['doc_no', 'Invoice / GRN no.', m.doc_no],
    ['Indent', m.indents?.indent_no],
    ['Gate pass', gpl ? gpl.gate_passes?.gp_no || gpl.gate_pass_id : ''],
    ['Back on gate pass', m.gate_pass_id ? gpNo[m.gate_pass_id] || m.gate_pass_id : ''],
    ['rack_no', 'Rack', m.rack_no],
    ['note', 'Remarks', m.note],
  ].map((x) => (x.length === 2 ? [null, ...x] : x))
    .filter(([k, , v]) => v != null && v !== '' && !(canEdit && k && fields.includes(k)));
  const hasHist = hist && hist.length > 0;

  return (
    <div className="modalshade" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className={'modal emodal' + (hasHist && canEdit ? ' wide' : '')} role="dialog" aria-modal="true" aria-labelledby="em_title" onSubmit={save}>
        <div className="details-top">
          <div>
            <h2 id="em_title">{canEdit ? 'Edit entry' : 'Entry history'}</h2>
            <div className="note"><span className={'pill ' + typePill(m)}>{typeLabel(m)}</span> <b>{m.items?.name || m.code}</b> · {when(m.created_at)} · {m.profiles?.full_name}</div>
          </div>
          <button type="button" className="sm" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>
        <div className="modalbody">
          {facts.length > 0 && (
            <dl className="emfacts">
              {facts.map(([k, l, v]) => <div key={l} className={k === 'note' ? 'wide' : ''}><dt>{l}</dt><dd>{v}</dd></div>)}
            </dl>
          )}
          <div className={'embody' + (hasHist && canEdit ? ' two' : '')}>
          {canEdit && (
            <div className="grid g3">
              {fields.includes('qty') && (
                <div className="f"><label htmlFor="em_qty">Quantity{unit && ` (${unit})`} <i>*</i></label>
                  <input id="em_qty" type="number" min="0" step="any" inputMode="decimal" value={f.qty} onChange={set('qty')} /></div>
              )}
              {fields.includes('cost') && (
                <div className="f"><label htmlFor="em_cost">Cost per unit (₹) <i>*</i></label>
                  <input id="em_cost" type="number" min="0" step="any" inputMode="decimal" value={f.cost} onChange={set('cost')} /></div>
              )}
              {fields.includes('party') && (isOut ? (
                <div className="f"><label htmlFor="em_party">Issued to <i>*</i></label>
                  <Combo id="em_party" free options={personOptions} text={f.party} onText={partyText}
                    onPick={(o) => { const p = people.find((x) => x.id === o.key); if (p?.designation) setF((q) => ({ ...q, designation: p.designation })); }} /></div>
              ) : (
                <div className="f"><label htmlFor="em_party">Vendor name</label>
                  <Combo id="em_party" free options={vendorOptions} text={f.party} onText={setT('party')} /></div>
              ))}
              {fields.includes('designation') && (
                <div className="f"><label htmlFor="em_desig">Designation <i>*</i></label>
                  <input id="em_desig" value={f.designation} onChange={set('designation')} /></div>
              )}
              {fields.includes('plant') && (
                <div className="f"><label htmlFor="em_plant">Plant name <i>*</i></label>
                  <select id="em_plant" value={f.plant} onChange={set('plant')}>
                    <option value="">Choose…</option>
                    {[...new Set([...PLANTS, ...(m.plant ? [m.plant] : [])])].map((p) => <option key={p}>{p}</option>)}
                  </select></div>
              )}
              {fields.includes('place') && (
                <div className="f"><label htmlFor="em_place">Place</label>
                  <Combo id="em_place" free options={placeOptions} text={f.place} onText={setT('place')} /></div>
              )}
              <div className="f"><label htmlFor="em_doc">Invoice / GRN no.</label><input id="em_doc" value={f.doc_no} onChange={set('doc_no')} /></div>
              <div className="f"><label htmlFor="em_rack">Rack number{m.type === 'in' && !m.is_opening && <> <i>*</i></>}</label>
                <Combo id="em_rack" free options={rackOptions} text={f.rack_no} onText={setT('rack_no')} /></div>
              <div className="f span2"><label htmlFor="em_note">Remarks</label><input id="em_note" value={f.note} onChange={set('note')} /></div>
              <div className="f full"><label htmlFor="em_reason">Reason for change <i>*</i></label>
                <input id="em_reason" ref={reasonRef} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            </div>
          )}

          {hasHist && (
            <div className="ehist">
              <h3>History</h3>
              <ul>
                {hist.map((h) => (
                  <li key={h.id}>
                    <div className="note"><b>{h.action === 'remove' ? 'Removed' : 'Edited'}</b> · {when(h.edited_at)} · {h.profiles?.full_name || '—'}</div>
                    {h.action === 'edit' && Object.entries(h.changes || {}).map(([k, v]) => (
                      <div key={k}>{LABELS[k] || k}: <s>{show(k, v?.from)}</s> → <b>{show(k, v?.to)}</b></div>
                    ))}
                    {h.reason && <div className="note">Reason: {h.reason}</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          </div>
        </div>
        {err && <p className="err">{err}</p>}
        <div className="acts">
          {canEdit && <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>}
          <button type="button" onClick={onClose} disabled={busy}>{canEdit ? 'Cancel' : 'Close'}</button>
          {isAdmin && <button type="button" className="danger" style={{ marginLeft: 'auto' }} disabled={busy} onClick={remove}>{armed ? 'Confirm remove' : 'Remove entry'}</button>}
        </div>
      </form>
    </div>
  );
}
