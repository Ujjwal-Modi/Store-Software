'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fmt, when, startOfToday, downloadCsv } from '@/lib/format';
import EntryForm from './EntryForm';
import CameraScanner from './CameraScanner';
import AdminUsers from './AdminUsers';
import Products from './Products';
import Logo from './Logo';

const MOVE_FIELDS = 'id, code, type, qty, party, designation, plant, doc_no, rack_no, note, created_at, items(name, unit), profiles(full_name)';

export default function Register({ session }) {
  const userId = session.user.id;
  const [view, setView] = useState('scan'); // scan | products | users
  const [mode, setMode] = useState('in');
  const [stock, setStock] = useState([]);
  const [moves, setMoves] = useState([]);
  const [today, setToday] = useState({ in: 0, out: 0 });
  const [profile, setProfile] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState(null);
  const [camera, setCamera] = useState(false);
  const [toast, setToast] = useState(null);
  const [lf, setLf] = useState('');
  const [rf, setRf] = useState(''); // rack filter for the log
  const [armed, setArmed] = useState(null);
  const scanRef = useRef(null);
  const timer = useRef(null);
  const toastTimer = useRef(null);

  // Short message that disappears by itself (errors stay a little longer)
  const say = useCallback((text, bad = false) => {
    clearTimeout(toastTimer.current);
    setToast(text ? { text, bad } : null);
    if (text) toastTimer.current = setTimeout(() => setToast(null), bad ? 8000 : 3500);
  }, []);

  const load = useCallback(async () => {
    const [s, m, t] = await Promise.all([
      supabase.from('stock_balance').select('*').order('name'),
      supabase.from('movements').select(MOVE_FIELDS).order('created_at', { ascending: false }).limit(300),
      supabase.from('movements').select('type, qty').gte('created_at', startOfToday().toISOString()),
    ]);
    const err = s.error || m.error || t.error;
    if (err) return say('Could not load data: ' + err.message, true);
    setStock(s.data);
    setMoves(m.data);
    const tt = { in: 0, out: 0 };
    for (const r of t.data) tt[r.type] += Number(r.qty);
    setToday(tt);
    setLoaded(true);
  }, [say]);

  useEffect(() => {
    load();
    supabase.from('profiles').select('full_name, role').eq('id', userId).single().then(({ data }) => setProfile(data));
    const reload = () => { clearTimeout(timer.current); timer.current = setTimeout(load, 300); };
    const ch = supabase
      .channel('stock-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'movements' }, reload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, reload)
      .subscribe();
    return () => { clearTimeout(timer.current); clearTimeout(toastTimer.current); supabase.removeChannel(ch); };
  }, [load, userId]);

  useEffect(() => { if (view === 'scan') scanRef.current?.focus(); }, [view]);

  const byCode = useMemo(() => Object.fromEntries(stock.map((i) => [i.code, i])), [stock]);
  const isAdmin = profile?.role === 'admin';
  const uniq = (arr) => [...new Set(arr.map((v) => (v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const racks = useMemo(() => uniq([...stock.map((i) => i.rack_no), ...moves.map((m) => m.rack_no)]), [stock, moves]);
  const plants = useMemo(() => uniq(moves.map((m) => m.plant)), [moves]);
  const designations = useMemo(() => uniq(moves.map((m) => m.designation)), [moves]);

  const openEntry = useCallback((code) => {
    setCurrent(code);
    setCamera(false);
    setTimeout(() => document.getElementById('slip')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }, []);

  const onCamResult = useCallback((code) => openEntry(code), [openEntry]);
  const closeCam = useCallback(() => setCamera(false), []);

  function entryFromProducts(code, m) {
    setMode(m);
    setView('scan');
    openEntry(code);
  }

  function closeEntry() {
    setCurrent(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => scanRef.current?.focus(), 300);
  }

  function onScanKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const c = e.currentTarget.value.trim();
    e.currentTarget.value = '';
    if (c) openEntry(c);
  }

  async function removeMove(id) {
    if (armed !== id) {
      setArmed(id);
      setTimeout(() => setArmed((a) => (a === id ? null : a)), 4000);
      return;
    }
    setArmed(null);
    const { error } = await supabase.from('movements').delete().eq('id', id);
    if (error) say('Could not remove that entry: ' + error.message, true);
    else { say('Entry removed. Stock recalculated.'); load(); }
  }

  // Entry's own rack, or the item's current rack for older entries saved without one
  function rackMatch(m) {
    if (!rf) return true;
    return (m.rack_no || byCode[m.code]?.rack_no || '').trim().toUpperCase() === rf.toUpperCase();
  }

  async function exportLog() {
    const { data, error } = await supabase.from('movements').select(MOVE_FIELDS).order('created_at').range(0, 49999);
    if (error) return say('Export failed: ' + error.message, true);
    downloadCsv(`movement-log${rf ? '-rack-' + rf : ''}-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Date time', 'Type', 'Item', 'Barcode', 'Qty', 'Unit', 'Supplier / Issued to', 'Designation', 'Plant', 'Invoice / GRN no.', 'Rack no.', 'Remarks', 'Entered by'],
      ...data.filter(rackMatch).map((m) => [when(m.created_at), m.type.toUpperCase(), m.items?.name, m.code, m.qty, m.items?.unit, m.party, m.designation, m.plant, m.doc_no, m.rack_no, m.note, m.profiles?.full_name]),
    ]);
  }

  const lowCount = stock.filter((i) => Number(i.min_stock) > 0 && Number(i.balance) <= Number(i.min_stock)).length;
  const t0 = startOfToday();
  const shownMoves = moves.filter((m) => rackMatch(m) && (!lf || (lf === 'today' ? new Date(m.created_at) >= t0 : m.type === lf)));
  const tab = (v, label) => (
    <button type="button" className={'tab' + (view === v ? ' on' : '')} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>{label}</button>
  );

  return (
    <div className={mode === 'in' ? 'mode-in' : 'mode-out'}>
      <header className="appbar">
        <div className="wrap bar">
          <Logo />
          <span className="apptitle">Stock Register</span>
          <div className="who">
            <span>{profile?.full_name || session.user.email}{isAdmin ? ' · Admin' : ''}</span>
            <button type="button" className="ghost" onClick={() => supabase.auth.signOut()}>Sign out</button>
          </div>
        </div>
      </header>
      <nav className="navbar" aria-label="Sections">
        <div className="wrap tabs">
          {tab('scan', 'Stock entry')}
          {tab('products', 'All products')}
          {isAdmin && tab('users', 'Manage users')}
        </div>
      </nav>

      {view === 'scan' && (
        <>
          <section className="band hero">
            <div className="wrap">
              <div className="top">
                <h1>Stock register</h1>
                <div className="modes" role="group" aria-label="Entry type">
                  <button type="button" className={'in' + (mode === 'in' ? ' on' : '')} aria-pressed={mode === 'in'} onClick={() => { setMode('in'); scanRef.current?.focus(); }}>▼ Stock IN</button>
                  <button type="button" className={'out' + (mode === 'out' ? ' on' : '')} aria-pressed={mode === 'out'} onClick={() => { setMode('out'); scanRef.current?.focus(); }}>▲ Stock OUT</button>
                </div>
              </div>
              <div className="scanrow">
                <div className="scanbox">
                  <svg width="34" height="26" viewBox="0 0 34 26" aria-hidden="true"><g fill="currentColor"><rect x="0" width="3" height="26" /><rect x="5" width="1.5" height="26" /><rect x="9" width="3" height="26" /><rect x="14" width="1.5" height="26" /><rect x="18" width="4" height="26" /><rect x="24" width="1.5" height="26" /><rect x="28" width="2" height="26" /><rect x="32" width="2" height="26" /></g></svg>
                  <span className="modetag" aria-hidden="true" />
                  <input ref={scanRef} autoComplete="off" inputMode="numeric" placeholder="Scan or type barcode, then Enter" aria-label="Barcode" onKeyDown={onScanKey} />
                </div>
                <button type="button" className="cambtn" onClick={() => setCamera((c) => !c)}>📷 {camera ? 'Close camera' : 'Scan with camera'}</button>
              </div>
              {camera && <CameraScanner onResult={onCamResult} onClose={closeCam} />}
            </div>
          </section>

          {current && (
            <section id="slip" className="band slipband">
              <div className="wrap">
                <EntryForm
                  key={current + mode}
                  code={current}
                  mode={mode}
                  item={byCode[current]}
                  userId={userId}
                  onSaved={(msg) => { say(msg); closeEntry(); load(); }}
                  onCancel={closeEntry}
                  onSwitchIn={() => setMode('in')}
                  plants={plants}
                  designations={designations}
                />
              </div>
            </section>
          )}

          <section className="band" style={{ paddingBottom: 0 }}>
            <div className="wrap figs">
              <div><span>Products registered</span><b>{fmt(stock.length)}</b></div>
              <div><span>Received today (units)</span><b className="fin">{fmt(today.in)}</b></div>
              <div><span>Issued today (units)</span><b className="fout">{fmt(today.out)}</b></div>
              <div><span>Low-stock products</span><b className={lowCount ? 'low' : ''}>{fmt(lowCount)}</b></div>
            </div>
          </section>

          <section className="band">
            <div className="wrap">
              <div className="head">
                <h2>Movement log</h2>
                <div className="tools">
                  <select aria-label="Filter log" value={lf} onChange={(e) => setLf(e.target.value)}>
                    <option value="">All entries</option><option value="in">IN only</option><option value="out">OUT only</option><option value="today">Today only</option>
                  </select>
                  <select aria-label="Filter by rack" value={rf} onChange={(e) => setRf(e.target.value)}>
                    <option value="">All racks</option>
                    {racks.map((r) => <option key={r} value={r}>Rack {r}</option>)}
                  </select>
                  <button type="button" onClick={exportLog}>Download CSV</button>
                </div>
              </div>
              {!loaded ? <div className="empty">Loading log…</div>
                : !shownMoves.length ? <div className="empty">No entries yet.</div>
                : (
                  <div className="scroll">
                    <table className="stack">
                      <thead><tr><th>When</th><th>Type</th><th>Item</th><th className="num">Qty</th><th>Supplier / Issued to</th><th>Plant</th><th>Invoice no.</th><th>Rack</th><th>By</th>{isAdmin && <th />}</tr></thead>
                      <tbody>
                        {shownMoves.map((m) => (
                          <tr key={m.id}>
                            <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                            <td data-l="Type"><span className={'pill ' + (m.type === 'in' ? 'pin' : 'pout')}>{m.type === 'in' ? 'IN' : 'OUT'}</span></td>
                            <td data-l="Item">{m.items?.name || m.code}{m.note && <div className="note">{m.note}</div>}</td>
                            <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                            <td data-l="Supplier / Issued to">{m.party}{m.designation && <div className="note">{m.designation}</div>}</td>
                            <td data-l="Plant">{m.plant}</td>
                            <td data-l="Invoice no.">{m.doc_no}</td>
                            <td data-l="Rack">{m.rack_no}</td>
                            <td data-l="By">{m.profiles?.full_name}</td>
                            {isAdmin && <td><button type="button" className="sm danger" onClick={() => removeMove(m.id)}>{armed === m.id ? 'Confirm remove' : 'Remove'}</button></td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              <p className="note">Showing the latest 300 entries. Download CSV gives the full history.</p>
            </div>
          </section>
        </>
      )}

      {view === 'products' && <Products stock={stock} racks={racks} loaded={loaded} isAdmin={isAdmin} onEntry={entryFromProducts} say={say} />}
      {view === 'users' && isAdmin && <AdminUsers myId={userId} />}

      {toast && <div className={'toast' + (toast.bad ? ' bad' : '')} role="status" onClick={() => setToast(null)}>{toast.text}</div>}
    </div>
  );
}
