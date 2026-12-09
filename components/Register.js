'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fmt, when, startOfToday, downloadCsv } from '@/lib/format';
import EntryForm from './EntryForm';
import CameraScanner from './CameraScanner';
import AdminUsers from './AdminUsers';

const MOVE_FIELDS = 'id, code, type, qty, party, vehicle, doc_no, batch, note, created_at, items(name, unit), profiles(full_name)';

export default function Register({ session }) {
  const userId = session.user.id;
  const [mode, setMode] = useState('in');
  const [stock, setStock] = useState([]);
  const [moves, setMoves] = useState([]);
  const [today, setToday] = useState({ in: 0, out: 0 });
  const [profile, setProfile] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState(null);
  const [camera, setCamera] = useState(false);
  const [status, setStatus] = useState({ text: '', warn: false });
  const [q, setQ] = useState('');
  const [lf, setLf] = useState('');
  const [armed, setArmed] = useState(null);
  const [showUsers, setShowUsers] = useState(false);
  const scanRef = useRef(null);
  const timer = useRef(null);

  const say = (text, warn = false) => setStatus({ text, warn });

  const load = useCallback(async () => {
    const [s, m, t] = await Promise.all([
      supabase.from('stock_balance').select('*').order('name'),
      supabase.from('movements').select(MOVE_FIELDS).order('created_at', { ascending: false }).limit(300),
      supabase.from('movements').select('type, qty').gte('created_at', startOfToday().toISOString()),
    ]);
    if (s.error || m.error || t.error) {
      say('Could not load data: ' + (s.error || m.error || t.error).message, true);
      return;
    }
    setStock(s.data);
    setMoves(m.data);
    const tt = { in: 0, out: 0 };
    for (const r of t.data) tt[r.type] += Number(r.qty);
    setToday(tt);
    setLoaded(true);
  }, []);

  // First load, my role, and live updates from other screens
  useEffect(() => {
    load();
    supabase.from('profiles').select('full_name, role').eq('id', userId).single().then(({ data }) => setProfile(data));
    const reload = () => { clearTimeout(timer.current); timer.current = setTimeout(load, 300); };
    const ch = supabase
      .channel('stock-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'movements' }, reload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, reload)
      .subscribe();
    return () => { clearTimeout(timer.current); supabase.removeChannel(ch); };
  }, [load, userId]);

  useEffect(() => { scanRef.current?.focus(); }, []);

  const byCode = useMemo(() => Object.fromEntries(stock.map((i) => [i.code, i])), [stock]);
  const isAdmin = profile?.role === 'admin';

  const openEntry = useCallback((code) => {
    setCurrent(code);
    setCamera(false);
    setTimeout(() => document.getElementById('slip')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }, []);

  const onCamResult = useCallback((code) => { say('Read barcode ' + code); openEntry(code); }, [openEntry]);
  const closeCam = useCallback(() => setCamera(false), []);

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

  async function exportLog() {
    const { data, error } = await supabase.from('movements').select(MOVE_FIELDS).order('created_at').range(0, 49999);
    if (error) return say('Export failed: ' + error.message, true);
    downloadCsv(`movement-log-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Date time', 'Type', 'Item', 'Barcode', 'Qty', 'Unit', 'Party', 'Vehicle', 'Doc no.', 'Batch', 'Remarks', 'Entered by'],
      ...data.map((m) => [when(m.created_at), m.type.toUpperCase(), m.items?.name, m.code, m.qty, m.items?.unit, m.party, m.vehicle, m.doc_no, m.batch, m.note, m.profiles?.full_name]),
    ]);
  }

  function exportStock() {
    downloadCsv(`stock-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Item', 'Barcode', 'Category', 'Unit', 'Received', 'Dispatched', 'In stock', 'Low-stock level'],
      ...stock.map((i) => [i.name, i.code, i.category, i.unit, i.total_in, i.total_out, i.balance, i.min_stock || '']),
    ]);
  }

  const isLow = (i) => Number(i.min_stock) > 0 && Number(i.balance) <= Number(i.min_stock);
  const lowCount = stock.filter(isLow).length;
  const ql = q.trim().toLowerCase();
  const shownStock = stock.filter((i) => !ql || i.name.toLowerCase().includes(ql) || i.code.toLowerCase().includes(ql) || (i.category || '').toLowerCase().includes(ql));
  const t0 = startOfToday();
  const shownMoves = moves.filter((m) => !lf || (lf === 'today' ? new Date(m.created_at) >= t0 : m.type === lf));

  return (
    <div className={mode === 'in' ? 'mode-in' : 'mode-out'}>
      <header className="band hero">
        <div className="wrap">
          <div className="top">
            <div>
              <h1>Barcode stock register</h1>
              <p>Scan on the way in, scan on the way out. The stock balance updates by itself.</p>
              <div className="who" style={{ marginTop: 10 }}>
                <span>Signed in as {profile?.full_name || session.user.email}{isAdmin ? ' (admin)' : ''}</span>
                {isAdmin && <button type="button" onClick={() => setShowUsers((v) => !v)}>{showUsers ? 'Close user manager' : 'Manage users'}</button>}
                <button type="button" onClick={() => supabase.auth.signOut()}>Sign out</button>
              </div>
            </div>
            <div className="modes" role="group" aria-label="Entry type">
              <button type="button" className={'in' + (mode === 'in' ? ' on' : '')} aria-pressed={mode === 'in'} onClick={() => { setMode('in'); scanRef.current?.focus(); }}>▼ Stock IN</button>
              <button type="button" className={'out' + (mode === 'out' ? ' on' : '')} aria-pressed={mode === 'out'} onClick={() => { setMode('out'); scanRef.current?.focus(); }}>▲ Stock OUT</button>
            </div>
          </div>
          <div className="scanrow">
            <div className="scanbox">
              <svg width="34" height="26" viewBox="0 0 34 26" aria-hidden="true"><g fill="currentColor"><rect x="0" width="3" height="26" /><rect x="5" width="1.5" height="26" /><rect x="9" width="3" height="26" /><rect x="14" width="1.5" height="26" /><rect x="18" width="4" height="26" /><rect x="24" width="1.5" height="26" /><rect x="28" width="2" height="26" /><rect x="32" width="2" height="26" /></g></svg>
              <input ref={scanRef} autoComplete="off" inputMode="numeric" placeholder="Scan or type barcode, then Enter" aria-label="Barcode" onKeyDown={onScanKey} />
            </div>
            <button type="button" className="cambtn" onClick={() => setCamera((c) => !c)}>📷 {camera ? 'Close camera' : 'Scan with camera'}</button>
          </div>
          {camera && <CameraScanner onResult={onCamResult} onClose={closeCam} />}
          <p className="hint">A USB or Bluetooth barcode scanner works directly: click the box and scan. On a phone or laptop, use the camera button.</p>
          <div className={'status' + (status.warn ? ' warn' : '')} role="status">{status.text}</div>
        </div>
      </header>

      {isAdmin && showUsers && <AdminUsers myId={userId} />}

      {current && (
        <section id="slip" className="band" style={{ borderBottom: '1px solid var(--line)' }}>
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
            />
          </div>
        </section>
      )}

      <section className="band" style={{ paddingBottom: 0 }}>
        <div className="wrap figs">
          <div><span>Items registered</span><b>{fmt(stock.length)}</b></div>
          <div><span>Received today (units)</span><b className="fin">{fmt(today.in)}</b></div>
          <div><span>Dispatched today (units)</span><b className="fout">{fmt(today.out)}</b></div>
          <div><span>Low-stock items</span><b className={lowCount ? 'low' : ''}>{fmt(lowCount)}</b></div>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <div className="head">
            <h2>Current stock</h2>
            <div className="tools">
              <input type="search" placeholder="Search item or barcode" aria-label="Search stock" value={q} onChange={(e) => setQ(e.target.value)} />
              <button type="button" onClick={exportStock}>Download CSV</button>
            </div>
          </div>
          {!loaded ? <div className="empty">Loading stock…</div>
            : !stock.length ? <div className="empty">No items yet. Scan a barcode above in <b>Stock IN</b> mode to register your first item.</div>
            : !shownStock.length ? <div className="empty">Nothing matches that search.</div>
            : (
              <table className="stack">
                <thead><tr><th>Item</th><th>Barcode</th><th>Category</th><th className="num">Received</th><th className="num">Dispatched</th><th className="num">In stock</th></tr></thead>
                <tbody>
                  {shownStock.map((i) => (
                    <tr key={i.code} className="click" tabIndex={0} onClick={() => openEntry(i.code)} onKeyDown={(e) => e.key === 'Enter' && openEntry(i.code)}>
                      <td data-l="Item"><b>{i.name}</b></td>
                      <td data-l="Barcode">{i.code}</td>
                      <td data-l="Category">{i.category}</td>
                      <td data-l="Received" className="num">{fmt(i.total_in)}</td>
                      <td data-l="Dispatched" className="num">{fmt(i.total_out)}</td>
                      <td data-l="In stock" className={'num' + (isLow(i) ? ' low' : '')}>{fmt(i.balance)} {i.unit}{isLow(i) ? ' ⚠' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          <p className="note">Click any row to make a new entry for that item.</p>
        </div>
      </section>

      <section className="band" style={{ paddingTop: 0 }}>
        <div className="wrap">
          <div className="head">
            <h2>Movement log</h2>
            <div className="tools">
              <select aria-label="Filter log" value={lf} onChange={(e) => setLf(e.target.value)}>
                <option value="">All entries</option><option value="in">IN only</option><option value="out">OUT only</option><option value="today">Today only</option>
              </select>
              <button type="button" onClick={exportLog}>Download CSV</button>
            </div>
          </div>
          {!loaded ? <div className="empty">Loading log…</div>
            : !shownMoves.length ? <div className="empty">No entries yet.</div>
            : (
              <div className="scroll">
                <table className="stack">
                  <thead><tr><th>When</th><th>Type</th><th>Item</th><th className="num">Qty</th><th>Party</th><th>Vehicle</th><th>Doc no.</th><th>Batch</th><th>By</th>{isAdmin && <th />}</tr></thead>
                  <tbody>
                    {shownMoves.map((m) => (
                      <tr key={m.id}>
                        <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                        <td data-l="Type"><span className={'pill ' + (m.type === 'in' ? 'pin' : 'pout')}>{m.type === 'in' ? 'IN' : 'OUT'}</span></td>
                        <td data-l="Item">{m.items?.name || m.code}{m.note && <div className="note">{m.note}</div>}</td>
                        <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                        <td data-l="Party">{m.party}</td>
                        <td data-l="Vehicle" style={{ whiteSpace: 'nowrap' }}>{m.vehicle}</td>
                        <td data-l="Doc no.">{m.doc_no}</td>
                        <td data-l="Batch">{m.batch}</td>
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
    </div>
  );
}
