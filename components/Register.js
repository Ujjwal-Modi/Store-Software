'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fetchAll } from '@/lib/fetchAll';
import { fmt, rs, when, startOfToday, downloadCsv, typeLabel, typePill } from '@/lib/format';
import { gatePassPdf } from '@/lib/pdf';
import { printGatePassSlip } from '@/lib/gatepassSlip';
import EntryForm from './EntryForm';
import LinkBarcode from './LinkBarcode';
import CameraScanner from './CameraScanner';
import AdminUsers from './AdminUsers';
import Products from './Products';
import Logo from './Logo';
import Dashboard from './Dashboard';
import Indents from './Indents';
import GatePasses from './GatePasses';
import Vendors from './Vendors';
import People from './People';
import Plants from './Plants';
import BarcodeGen from './BarcodeGen';
import EditMove from './EditMove';

const MOVE_FIELDS = 'id, created_by, code, type, qty, cost, party, designation, plant, place, doc_no, rack_no, note, indent_id, created_at, items(name, unit), profiles(full_name), indents(indent_no), gate_pass_items(gate_pass_id, gate_passes(gp_no))';
const MOVE_FIELDS6 = MOVE_FIELDS + ', gate_pass_id';
const MOVE_FIELDS9 = MOVE_FIELDS6 + ', is_opening';
const MOVE_FIELDS17 = MOVE_FIELDS9 + ', edit_count';
const MOVE_FIELDS20 = MOVE_FIELDS17 + ', scanned_barcode';
const OLD_FIELDS = 'id, created_by, code, type, qty, party, designation, plant, doc_no, rack_no, note, created_at, items(name, unit), profiles(full_name)';

// Gate pass a movement is on (the link comes back as an object or a one-item list)
const START = { view: 'dash', gp: null, vendor: null, person: null, plant: null, prod: null, prodShow: 'all' };

const gpOf = (m) => {
  const g = Array.isArray(m.gate_pass_items) ? m.gate_pass_items[0] : m.gate_pass_items;
  return g ? { id: g.gate_pass_id, no: g.gate_passes?.gp_no } : null;
};

export default function Register({ session }) {
  const userId = session.user.id;
  // Screen + open details live in one place and in the browser history, so Back goes to the previous screen
  const [nav, setNav] = useState(START);
  const navRef = useRef(START);
  const view = nav.view; // dash | scan | log | indent | products | gatepass | vendors | people | plants | users
  const [gatePasses, setGatePasses] = useState([]);
  const [gpLines, setGpLines] = useState([]);
  const [gpLoaded, setGpLoaded] = useState(false);
  const [gpNoLog, setGpNoLog] = useState({}); // gate pass numbers for the entries in the log
  const gpOpen = nav.gp; // gate pass whose details are open
  const [vendors, setVendors] = useState([]);
  const [vendorProducts, setVendorProducts] = useState([]);
  const [vendorReady, setVendorReady] = useState(null); // null = not loaded yet
  const [vLoaded, setVLoaded] = useState(false);
  const [people, setPeople] = useState([]);
  const [peopleReady, setPeopleReady] = useState(null); // null = not loaded yet
  const [pLoaded, setPLoaded] = useState(false);
  const [places, setPlaces] = useState([]);
  const [placesReady, setPlacesReady] = useState(null); // null = not loaded yet
  const [plants, setPlants] = useState([]);
  const [plantsLoaded, setPlantsLoaded] = useState(false);
  const [extraCodes, setExtraCodes] = useState([]);   // extra barcodes: [{ barcode, code }]
  const [extraReady, setExtraReady] = useState(null);  // null = not loaded yet, false = update 19 not run
  const [unknown, setUnknown] = useState(null);        // scanned barcode that is not registered
  const [scannedAs, setScannedAs] = useState(null);    // barcode actually scanned for the open entry (main or extra)
  const [plantRange, setPlantRange] = useState(null); // date range to open a plant with (from the Dashboard)
  const [logLevel, setLogLevel] = useState(9); // which database update the movement log could load with
  const [indentsOk, setIndentsOk] = useState(true);
  const [settingsOk, setSettingsOk] = useState(true);
  const [todayOpOk, setTodayOpOk] = useState(true);
  const vendorOpen = nav.vendor;
  const [preset, setPreset] = useState(null); // { gp } when receiving back from a gate pass
  const [indents, setIndents] = useState([]);
  const [version, setVersion] = useState(0);
  const [indentTab, setIndentTab] = useState('pending');
  const prodShow = nav.prodShow;
  const [gpSel, setGpSel] = useState(() => new Set());
  const [gpNote, setGpNote] = useState('');
  const [gpBusy, setGpBusy] = useState(false);
  const [mode, setMode] = useState('in'); // in | out | opening
  const [openSwitch, setOpenSwitch] = useState(true); // opening stock entry switched on (admin switch)
  const [openBusy, setOpenBusy] = useState(false);
  const [stock, setStock] = useState([]);
  const [moves, setMoves] = useState([]);
  const [today, setToday] = useState({ in: 0, out: 0, opening: 0 });
  const [profile, setProfile] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState(null);
  const [camera, setCamera] = useState(false);
  const [toast, setToast] = useState(null);
  const [lf, setLf] = useState('');
  const [rf, setRf] = useState(''); // rack filter for the log
  const [armed, setArmed] = useState(null);
  const [editing, setEditing] = useState(null); // movement open in the edit window
  // Start of this session: the newest entry number in the database when this tab signed in.
  // Kept for this browser tab, so a page reload keeps the same session.
  const SESSION_KEY = 'sr-session-' + session.user.id;
  const [sessionFrom, setSessionFrom] = useState(null);
  useEffect(() => {
    let saved = null;
    try { saved = sessionStorage.getItem(SESSION_KEY); } catch {}
    if (saved != null) { setSessionFrom(Number(saved)); return; }
    supabase.from('movements').select('id').order('id', { ascending: false }).limit(1).then(({ data, error }) => {
      if (error) return;
      const from = data?.[0]?.id || 0;
      try { sessionStorage.setItem(SESSION_KEY, String(from)); } catch {}
      setSessionFrom(from);
    });
  }, [SESSION_KEY]);
  const signOut = () => { try { sessionStorage.removeItem(SESSION_KEY); } catch {} supabase.auth.signOut(); };
  const [sq, setSq] = useState('');        // text in the scan box (barcode or product name)
  const [sOpen, setSOpen] = useState(false); // product name list under the scan box
  const [sHi, setSHi] = useState(-1);      // highlighted product in that list (-1 = none)
  const scanRef = useRef(null);
  const tabsRef = useRef(null);
  const menuBtnRef = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false); // side panel menu on phones
  const toastTimer = useRef(null);

  // Short message that disappears by itself (errors stay a little longer)
  const say = useCallback((text, bad = false) => {
    clearTimeout(toastTimer.current);
    setToast(text ? { text, bad } : null);
    if (text) toastTimer.current = setTimeout(() => setToast(null), bad ? 8000 : 3500);
  }, []);

  // ---- Loading data ----
  // The data is loaded in parts. When something changes, only the parts it affects load again,
  // and gate pass / vendor figures load only while a screen that shows them is open.
  const ALL = ['stock', 'log', 'indents', 'settings', 'gp', 'vendors', 'people', 'places', 'plants'];
  const stale = useRef(new Set(ALL));      // parts that need loading
  const need = useRef({ gp: false, vendors: false, people: false, places: false, plants: false });
  const loaders = useRef({});
  const running = useRef(false);
  const again = useRef(false);
  const coreOk = useRef({ stock: false, log: false });
  const live = useRef(false);              // live updates connected
  const expect = useRef(null);             // safety refresh after your own save

  loaders.current = {
    async stock() {
      const [s, xb] = await Promise.all([
        fetchAll(() => supabase.from('stock_balance').select('*').order('name').order('code')),
        fetchAll(() => supabase.from('item_barcodes').select('barcode, code').order('barcode')),
      ]);
      if (s.error) { say('Could not load data: ' + s.error.message, true); return false; }
      setStock(s.data);
      setExtraReady(!xb.error);
      setExtraCodes(xb.error ? [] : xb.data);
      return true;
    },
    async log() {
      const recent = (fields) => supabase.from('movements').select(fields).order('created_at', { ascending: false }).limit(300);
      const todays = (fields) => supabase.from('movements').select(fields).gte('created_at', startOfToday().toISOString()).order('id');
      let level = 20;
      let [m, t] = await Promise.all([recent(MOVE_FIELDS20), fetchAll(() => todays('type, qty, is_opening'))]);
      if (m.error) { level = 17; m = await recent(MOVE_FIELDS17); }
      setTodayOpOk(!t.error);
      // Older database (update 17 / 9 / 6 not run yet): load without the newer columns
      if (m.error) { level = 9; m = await recent(MOVE_FIELDS9); }
      if (m.error) { level = 6; m = await recent(MOVE_FIELDS6); }
      if (t.error) t = await fetchAll(() => todays('type, qty'));
      if (m.error) { level = 4; m = await recent(MOVE_FIELDS); }
      if (m.error) { level = 0; m = await recent(OLD_FIELDS); }
      const err = m.error || t.error;
      if (err) { say('Could not load data: ' + err.message, true); return false; }
      // Gate pass numbers for "Back on gate pass" entries in the log
      const ids = level >= 6 ? [...new Set(m.data.map((r) => r.gate_pass_id).filter(Boolean))] : [];
      if (ids.length) {
        const g = await supabase.from('gate_passes').select('id, gp_no').in('id', ids);
        if (!g.error) setGpNoLog(Object.fromEntries(g.data.map((r) => [r.id, r.gp_no])));
      }
      setLogLevel(level);
      setMoves(m.data);
      const tt = { in: 0, out: 0, opening: 0 };
      for (const r of t.data) tt[r.is_opening ? 'opening' : r.type] += Number(r.qty);
      setToday(tt);
      setVersion((v) => v + 1); // Dashboard figures follow stock entries
      return true;
    },
    async indents() {
      const ix = await fetchAll(() => supabase.from('indents').select('*, profiles(full_name)').order('id', { ascending: false }));
      setIndentsOk(!ix.error);
      setIndents(ix.error ? [] : ix.data);
      return true;
    },
    async settings() {
      const st = await supabase.from('app_settings').select('opening_stock_enabled').eq('id', 1).maybeSingle();
      setSettingsOk(!st.error);
      setOpenSwitch(st.data?.opening_stock_enabled !== false);
      return true;
    },
    async gp() {
      const [gs, gl] = await Promise.all([
        fetchAll(() => supabase.from('gate_pass_summary').select('*').order('id', { ascending: false })),
        fetchAll(() => supabase.from('gate_pass_lines').select('*').order('gate_pass_id').order('code')),
      ]);
      const ok = !gs.error && !gl.error;
      setGatePasses(ok ? gs.data : []);
      setGpLines(ok ? gl.data : []);
      setGpLoaded(true);
      return true;
    },
    async vendors() {
      const [vs, vp] = await Promise.all([
        fetchAll(() => supabase.from('vendor_summary').select('*').order('name').order('id')),
        fetchAll(() => supabase.from('vendor_products').select('*').order('vendor_id').order('code')),
      ]);
      const ok = !vs.error && !vp.error;
      setVendorReady(ok);
      setVendors(ok ? vs.data : []);
      setVendorProducts(ok ? vp.data : []);
      setVLoaded(true);
      return true;
    },
    async people() {
      const ps = await fetchAll(() => supabase.from('people_summary').select('*').order('name').order('id'));
      setPeopleReady(!ps.error);
      setPeople(ps.error ? [] : ps.data);
      setPLoaded(true);
      return true;
    },
    async places() {
      const ps = await fetchAll(() => supabase.from('place_summary').select('*').order('name').order('id'));
      setPlacesReady(!ps.error);
      setPlaces(ps.error ? [] : ps.data);
      return true;
    },
    async plants() {
      const ps = await fetchAll(() => supabase.from('plant_summary').select('*').order('plant'));
      setPlants(ps.error ? [] : ps.data);
      if (ps.error) setPlacesReady(false);
      setPlantsLoaded(true);
      return true;
    },
  };

  // Load every part that is out of date and needed now; one load at a time, so screens never jump back
  const refresh = useCallback(async () => {
    if (running.current) { again.current = true; return; }
    running.current = true;
    try {
      do {
        again.current = false;
        const parts = [...stale.current].filter((k) => (k in need.current ? need.current[k] : true));
        parts.forEach((k) => stale.current.delete(k));
        if (!parts.length) break;
        const ok = await Promise.all(parts.map((k) => loaders.current[k]()));
        parts.forEach((k, i) => { if (k in coreOk.current && ok[i]) coreOk.current[k] = true; });
        if (coreOk.current.stock && coreOk.current.log) setLoaded(true);
      } while (again.current);
    } finally {
      running.current = false;
    }
  }, []);

  const timerRef = useRef(null);
  const markStale = useCallback((parts, delay = 250) => {
    parts.forEach((k) => stale.current.add(k));
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(refresh, delay);
  }, [refresh]);

  // After your own save the live update refreshes the screen. If it doesn't arrive (connection
  // dropped), refresh anyway.
  const afterChange = useCallback((parts) => {
    clearTimeout(expect.current);
    if (!live.current) return markStale(parts, 0);
    expect.current = setTimeout(() => markStale(parts, 0), 2500);
  }, [markStale]);

  // Gate pass / vendor figures: load when a screen that uses them opens (if they changed meanwhile)
  const gpNeeded = view === 'gatepass' || (view === 'scan' && !!current);
  const vNeeded = view === 'vendors' || (view === 'scan' && !!current);
  const pNeeded = view === 'people' || view === 'plants' || (view === 'scan' && !!current);
  const plNeeded = view === 'plants' || (view === 'scan' && !!current);
  const ptNeeded = view === 'plants';
  need.current = { gp: gpNeeded, vendors: vNeeded, people: pNeeded, places: plNeeded, plants: ptNeeded };
  useEffect(() => {
    if ((gpNeeded && stale.current.has('gp')) || (vNeeded && stale.current.has('vendors')) || (pNeeded && stale.current.has('people'))
      || (plNeeded && stale.current.has('places')) || (ptNeeded && stale.current.has('plants'))) markStale([], 0);
  }, [gpNeeded, vNeeded, pNeeded, plNeeded, ptNeeded, markStale]);

  useEffect(() => {
    markStale(ALL, 0);
    supabase.from('profiles').select('full_name, role').eq('id', userId).single().then(({ data }) => setProfile(data));
    const changed = (parts) => () => { clearTimeout(expect.current); markStale(parts); };
    const onMove = (p) => {
      clearTimeout(expect.current);
      const n = p.new || {};
      const parts = ['stock', 'log', 'people', 'places', 'plants'];
      if (p.eventType === 'DELETE') parts.push('indents', 'gp', 'vendors');
      else {
        if (n.gate_pass_id) parts.push('gp');
        if (n.type === 'in' && n.vendor_id) parts.push('vendors');
      }
      markStale(parts);
    };
    let first = true;
    const ch = supabase
      .channel('stock-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'movements' }, onMove)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, changed(['stock']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'item_barcodes' }, changed(['stock']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'indents' }, changed(['indents']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'gate_pass_items' }, changed(['gp', 'log']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'gate_passes' }, changed(['gp', 'log']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vendors' }, changed(['vendors']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'people' }, changed(['people', 'log']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'places' }, changed(['places', 'plants', 'log']))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, changed(['settings']))
      .subscribe((status) => {
        live.current = status === 'SUBSCRIBED';
        // Reconnected after a break: changes made meanwhile were missed, so load everything again
        if (status === 'SUBSCRIBED' && !first) markStale(ALL);
        if (status === 'SUBSCRIBED') first = false;
      });
    return () => { clearTimeout(timerRef.current); clearTimeout(expect.current); clearTimeout(toastTimer.current); supabase.removeChannel(ch); };
  }, [userId, markStale]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the database supports (older databases show a "Database update needed" note)
  const needsUpdate = loaded && (!indentsOk || logLevel < 4);
  const editReady = logLevel >= 17;
  const gpReady = !needsUpdate && logLevel >= 6;
  const openReady = loaded && logLevel >= 9 && todayOpOk && settingsOk && (!stock.length || 'opening_qty' in stock[0]);
  const openOn = openReady && openSwitch;

  useEffect(() => { if (view === 'scan') scanRef.current?.focus(); }, [view]);

  // Opening stock switched off while someone is in Opening mode: back to Stock IN
  useEffect(() => { if (loaded && !openOn && mode === 'opening') { setMode('in'); setCurrent(null); } }, [loaded, openOn, mode]);

  // Admin switch: opening stock entry on / off for everyone
  const setOpening = useCallback(async (on) => {
    setOpenBusy(true);
    const { data, error } = await supabase.from('app_settings').update({ opening_stock_enabled: on }).eq('id', 1).select('opening_stock_enabled');
    setOpenBusy(false);
    if (error || !data?.length) return say('Could not change the setting: ' + (error?.message || 'only admins can do this'), true);
    setOpenSwitch(on);
    say(on ? 'Opening stock entry switched ON' : 'Opening stock entry switched OFF');
  }, [say]);

  // ---- Browser Back / Forward between screens and details ----
  const go = useCallback((patch, opened = null) => {
    const cur = navRef.current;
    const next = { ...cur, ...patch };
    if (Object.keys(next).every((k) => next[k] === cur[k])) return;
    navRef.current = next;
    setNav(next);
    // Switching from one open details panel to another of the same kind replaces it, so Close / Back still goes back to the list
    if (opened && cur[opened] != null && next.view === cur.view) window.history.replaceState({ app: 1, ...next, opened: window.history.state?.opened ?? null }, '');
    else window.history.pushState({ app: 1, ...next, opened }, '');
    if (patch.view && patch.view !== cur.view) window.scrollTo({ top: 0 });
  }, []);

  // Close a details panel: step back if it was just opened, otherwise just close it
  const closeDetail = useCallback((key) => {
    const st = window.history.state;
    if (st?.app && st.opened === key && st[key] != null) { window.history.back(); return; }
    const next = { ...navRef.current, [key]: null };
    navRef.current = next;
    setNav(next);
    window.history.replaceState({ app: 1, ...next }, '');
  }, []);

  useEffect(() => {
    window.history.replaceState({ app: 1, ...navRef.current }, '');
    const onPop = (e) => {
      const st = e.state?.app ? e.state : START;
      const next = { view: st.view || 'dash', gp: st.gp ?? null, vendor: st.vendor ?? null, person: st.person ?? null, plant: st.plant ?? null, prod: st.prod ?? null, prodShow: st.prodShow || 'all' };
      navRef.current = next;
      setNav(next);
      setCurrent(null);
      setCamera(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const byCode = useMemo(() => Object.fromEntries(stock.map((i) => [i.code, i])), [stock]);
  // Extra barcodes: barcode (lower case) -> product, and product -> its extra barcodes
  const byExtra = useMemo(() => Object.fromEntries(extraCodes.filter((x) => byCode[x.code]).map((x) => [x.barcode.toLowerCase(), byCode[x.code]])), [extraCodes, byCode]);
  const extrasOf = useMemo(() => {
    const m = {};
    for (const x of extraCodes) (m[x.code] ||= []).push(x.barcode);
    return m;
  }, [extraCodes]);
  // Product for a scanned / typed barcode (main or extra), or null
  const findBarcode = (c) => byCode[c] || stock.find((i) => i.code.toLowerCase() === c.toLowerCase()) || byExtra[c.toLowerCase()] || null;
  const isAdmin = profile?.role === 'admin';
  const uniq = (arr) => [...new Set(arr.map((v) => (v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const racks = useMemo(() => uniq([...stock.flatMap((i) => [i.rack_no, ...(i.racks || '').split(', ').filter((r) => r !== 'No rack')]), ...moves.map((m) => m.rack_no)].map((r) => (r || '').replace(/\s+/g, ' ').toUpperCase())), [stock, moves]);
  const pendingIndents = useMemo(() => indents.filter((i) => i.status === 'pending').sort((a, b) => a.id - b.id), [indents]);
  const myName = profile?.full_name || session.user.email;
  const designations = useMemo(() => uniq([...people.map((p) => p.designation), ...moves.map((m) => m.designation)]), [people, moves]);
  const gpNo = useMemo(() => ({ ...gpNoLog, ...Object.fromEntries(gatePasses.map((g) => [g.id, g.gp_no])) }), [gpNoLog, gatePasses]);

  function openGatePass(id) {
    go({ view: 'gatepass', gp: id }, 'gp');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const openEntry = useCallback((code, as = null) => {
    setCurrent(code);
    setScannedAs(as || code);
    setCamera(false);
    setTimeout(() => document.getElementById('slip')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }, []);

  // A scanned barcode: open its product, or ask whether it is a new product or another barcode of one
  function openScanned(c) {
    const hit = findBarcode(c);
    if (hit) {
      setUnknown(null);
      const extra = extraCodes.find((x) => x.code === hit.code && x.barcode.toLowerCase() === c.toLowerCase());
      openEntry(hit.code, extra ? extra.barcode : hit.code);
      return;
    }
    if (extraReady) {
      setCurrent(null);
      setCamera(false);
      setUnknown(c);
      setTimeout(() => document.getElementById('slip')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
      return;
    }
    openEntry(c);
  }
  const scannedRef = useRef(openScanned);
  scannedRef.current = openScanned;
  const onCamResult = useCallback((code) => scannedRef.current(code), []);
  const closeCam = useCallback(() => setCamera(false), []);

  function entryFromProducts(code, m, pre = null) {
    setPreset(pre);
    setMode(m);
    go({ view: 'scan' });
    openEntry(code);
  }

  // Products whose name (or barcode / rack / category) contains every typed word
  const scanMatches = useMemo(() => {
    const words = sq.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length || sq.trim().length < 2) return [];
    const hits = stock.filter((i) => {
      const h = [i.name, i.code, i.rack_no, i.racks, i.category, i.product_code, ...(extrasOf[i.code] || [])].filter(Boolean).join(' ').toLowerCase();
      return words.every((w) => h.includes(w));
    });
    const first = words[0];
    const rank = (i) => ((i.name || '').toLowerCase().startsWith(first) ? 0 : (i.name || '').toLowerCase().includes(first) ? 1 : 2);
    return hits.sort((a, b) => rank(a) - rank(b) || (a.name || '').localeCompare(b.name || '')).slice(0, 12);
  }, [sq, stock, extrasOf]);

  // Matches on the product name only (barcode / rack hits don't stop a new barcode being entered)
  const nameMatches = (t) => {
    const words = t.toLowerCase().split(/\s+/).filter(Boolean);
    return scanMatches.filter((i) => words.every((w) => (i.name || '').toLowerCase().includes(w)));
  };

  function clearScan() {
    if (scanRef.current) scanRef.current.value = '';
    setSq('');
    setSOpen(false);
    setSHi(-1);
  }

  function pickScan(item) {
    clearScan();
    if (window.matchMedia?.('(pointer: coarse)').matches) scanRef.current?.blur();
    setPreset(null);
    setUnknown(null);
    openEntry(item.code);
  }

  function onScanKey(e) {
    if (!sOpen || !scanMatches.length) {
      if (e.key === 'ArrowDown' && scanMatches.length) { e.preventDefault(); setSOpen(true); setSHi(0); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSHi((h) => Math.min(h + 1, scanMatches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSHi((h) => Math.max(h - 1, -1)); }
    else if (e.key === 'Escape') { setSOpen(false); setSHi(-1); }
  }

  useEffect(() => {
    document.getElementById('scanlist')?.querySelector('li.hi')?.scrollIntoView({ block: 'nearest' });
  }, [sHi]);

  function closeEntry() {
    setCurrent(null);
    setUnknown(null);
    setPreset(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => scanRef.current?.focus(), 300);
  }

  // Scan box is a form, so the Enter button, a scanner's Enter and the phone keypad's Go / Enter all open the entry
  function onScanSubmit(e) {
    e.preventDefault();
    const box = scanRef.current;
    const c = (box?.value || '').trim();
    if (!c) { box?.focus(); return; }
    // A product picked with the arrow keys
    if (sOpen && sHi >= 0 && scanMatches[sHi]) { pickScan(scanMatches[sHi]); return; }
    // Exact barcode (a scanner types the code and presses Enter)
    const exact = findBarcode(c);
    if (exact) {
      clearScan();
      if (window.matchMedia?.('(pointer: coarse)').matches) box.blur();
      setPreset(null);
      openScanned(c);
      return;
    }
    // Product name typed
    const byName = nameMatches(c);
    if (byName.length === 1) { pickScan(byName[0]); return; }
    if (byName.length > 1) {
      setSOpen(true); setSHi(0);
      say(byName.length + (byName.length === 12 ? '+' : '') + ' products match "' + c + '". Pick one from the list.');
      return;
    }
    // Not a known barcode or product name: treat it as a (new) barcode
    clearScan();
    // On phones, close the keypad so the entry slip is visible
    if (window.matchMedia?.('(pointer: coarse)').matches) box.blur();
    setPreset(null);
    openScanned(c);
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
    else { say('Entry removed. Stock recalculated.'); afterChange(['stock', 'log', 'indents', 'gp', 'vendors', 'people', 'places', 'plants']); }
  }

  // Movement log: clicking a row opens the entry (not when clicking its buttons / tick box, or selecting text)
  function openLogRow(e, m) {
    if (e.target.closest('button, a, input, select, label, .nopen')) return;
    if (window.getSelection?.().toString()) return;
    setEditing(m);
  }

  // Entry's own rack, or the item's current rack for older entries saved without one
  function rackMatch(m) {
    if (!rf) return true;
    return (m.rack_no || byCode[m.code]?.rack_no || '').trim().toUpperCase() === rf.toUpperCase();
  }

  async function exportLog() {
    const base = openReady ? MOVE_FIELDS9 : gpReady ? MOVE_FIELDS6 : MOVE_FIELDS;
    let { data, error } = await fetchAll(() => supabase.from('movements').select(base + ', scanned_barcode').order('created_at').order('id'));
    if (error) ({ data, error } = await fetchAll(() => supabase.from('movements').select(base).order('created_at').order('id')));
    if (error) return say('Export failed: ' + error.message, true);
    // Gate pass numbers for every entry received back (not only the ones in the log)
    const all = gpReady ? await fetchAll(() => supabase.from('gate_passes').select('id, gp_no').order('id')) : { data: [] };
    const gpNo = { ...gpNoLog, ...Object.fromEntries((all.data || []).map((g) => [g.id, g.gp_no])) };
    downloadCsv(`movement-log${rf ? '-rack-' + rf : ''}-${new Date().toLocaleDateString('en-CA')}.csv`, [
      ['Date time', 'Type', 'Item', 'Barcode', 'Scanned barcode', 'Qty', 'Unit', 'Cost per unit', 'Value', 'Vendor / Issued to', 'Designation', 'Plant', 'Place', 'Invoice / GRN no.', 'Indent no.', 'Gate pass no.', 'Received back on gate pass', 'Rack no.', 'Remarks', 'Entered by'],
      ...data.filter(rackMatch).map((m) => [when(m.created_at), typeLabel(m), m.items?.name, m.code, m.scanned_barcode || m.code, m.qty, m.items?.unit, m.cost, m.cost != null ? Number(m.qty) * Number(m.cost) : '', m.party, m.designation, m.plant, m.place, m.doc_no, m.indents?.indent_no, gpOf(m)?.no, m.gate_pass_id ? gpNo[m.gate_pass_id] || m.gate_pass_id : '', m.rack_no, m.note, m.profiles?.full_name]),
    ]);
  }

  // ---- Gate pass: tick several stock OUT entries, then make one gate pass PDF ----
  function toggleGp(id) {
    setGpSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function selectTodayOuts() {
    const t = startOfToday();
    setGpSel(new Set(moves.filter((m) => m.type === 'out' && !gpOf(m) && new Date(m.created_at) >= t).map((m) => m.id)));
  }
  // how: 'pdf' = A4 PDF download, 'slip' = print on the 3-inch roll printer
  async function printGatePass(id, how = 'pdf') {
    const { data, error } = await supabase.from('gate_pass_items')
      .select('movement_id, gate_passes(*), movements(code, qty, party, designation, plant, place, note, created_at, items(name, unit))')
      .eq('gate_pass_id', id);
    if (error || !data?.length) return say('Could not load the gate pass: ' + (error?.message || 'not found'), true);
    const lines = data.map((r) => r.movements).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    try {
      if (how === 'slip') await printGatePassSlip(data[0].gate_passes, lines, myName);
      else await gatePassPdf(data[0].gate_passes, lines, myName);
    } catch (e) { say((how === 'slip' ? 'Could not print the gate pass: ' : 'Could not make the PDF: ') + e.message, true); }
  }
  async function createGatePass() {
    if (!gpSel.size) return;
    setGpBusy(true);
    const { data, error } = await supabase.rpc('create_gate_pass', { p_movements: [...gpSel], p_vehicle: null, p_note: gpNote });
    setGpBusy(false);
    if (error) return say('Could not create the gate pass: ' + error.message, true);
    const gp = Array.isArray(data) ? data[0] : data;
    setGpSel(new Set());
    setGpNote('');
    say(`Gate pass ${gp.gp_no} created`);
    afterChange(['gp', 'log']);
    await printGatePass(gp.id, 'slip');   // 3-inch roll printer
    printGatePass(gp.id);                 // and the A4 PDF copy
  }

  // Phones: side panel menu. Esc closes it; the page behind doesn't scroll while it's open.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e) => { if (e.key === 'Escape') { setMenuOpen(false); menuBtnRef.current?.focus(); } };
    const onWide = () => { if (window.innerWidth >= 1280) setMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onWide);
    document.body.classList.add('menu-open');
    setTimeout(() => (tabsRef.current?.querySelector('.tab.on') || tabsRef.current?.querySelector('.tab'))?.focus(), 60);
    return () => { document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onWide); document.body.classList.remove('menu-open'); };
  }, [menuOpen]);
  useEffect(() => { setMenuOpen(false); }, [view]);

  // Phones: keep the active section tab in view in the scrolling tab strip
  useEffect(() => {
    const strip = tabsRef.current;
    const el = strip?.querySelector('.tab.on');
    if (!el || strip.scrollWidth <= strip.clientWidth) return;
    const left = el.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    strip.scrollTo({ left: left - (strip.clientWidth - el.offsetWidth) / 2, behavior: 'smooth' });
  }, [view]);

  // Update 8 adds the critical flag to products
  const critReady = loaded && (!stock.length || 'critical' in stock[0]);
  // Update 18 adds the optional product code
  const codeReady = loaded && (!stock.length || 'product_code' in stock[0]);
  // Update 20 adds stock value by vendor (lots)
  const lotReady = loaded && (!stock.length || 'stock_value' in stock[0]);
  // Update 22 adds stock by rack
  const rackReady = loaded && (!stock.length || 'racks' in stock[0]);
  // Update 23 keeps each barcode's stock on each rack
  const bcRackReady = loaded && (!stock.length || 'rack_by_barcode' in stock[0]);
  const t0 = startOfToday();
  const shownMoves = moves.filter((m) => rackMatch(m) && (!lf || (lf === 'today' ? new Date(m.created_at) >= t0
    : lf === 'opening' ? m.is_opening : lf === 'in' ? m.type === 'in' && !m.is_opening : m.type === lf)));
  const openDone = stock.filter((i) => i.opening_qty != null).length;
  // Entries this user saved in this session (this browser tab, since signing in)
  const sessionMoves = sessionFrom == null ? [] : moves.filter((m) => m.created_by === userId && m.id > sessionFrom);
  const tab = (v, label) => (
    <button type="button" className={'tab' + (view === v ? ' on' : '')} aria-current={view === v ? 'page' : undefined}
      onClick={() => { setMenuOpen(false); go(v === 'products' ? { view: v, prodShow: 'all', prod: null } : { view: v }); }}>{label}</button>
  );
  const SECTIONS = { dash: 'Dashboard', scan: 'Stock entry', log: 'Movement log', barcode: 'Barcode generator', indent: 'Indent', products: 'All products', gatepass: 'Gate passes', vendors: 'Vendors', people: 'People', plants: 'Plants', users: 'Manage users' };

  return (
    <div className={mode === 'in' ? 'mode-in' : mode === 'out' ? 'mode-out' : 'mode-open'}>
      <header className="appbar">
        <div className="wrap bar">
          <Logo />
          <span className="apptitle">Stock Register</span>
          <div className="who">
            <span>{profile?.full_name || session.user.email}{isAdmin ? ' · Admin' : ''}</span>
            <button type="button" className="ghost" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </header>
      <nav className="navbar" aria-label="Sections">
        <div className="mnav">
          <button type="button" ref={menuBtnRef} className="menubtn" aria-expanded={menuOpen} aria-controls="side-menu" onClick={() => setMenuOpen(true)}>
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
            <span className="vh">Open menu</span>
          </button>
          <span className="mnav-cur">{SECTIONS[view] || ''}</span>
        </div>
        {menuOpen && <div className="navshade" aria-hidden="true" onClick={() => setMenuOpen(false)} />}
        <div id="side-menu" className={'wrap tabs' + (menuOpen ? ' open' : '')} ref={tabsRef}>
          <div className="drawer-head">
            <b>Menu</b>
            <button type="button" className="ghost" onClick={() => { setMenuOpen(false); menuBtnRef.current?.focus(); }} aria-label="Close menu">✕</button>
          </div>
          {tab('dash', 'Dashboard')}
          {tab('scan', 'Stock entry')}
          {tab('log', 'Movement log')}
          {tab('barcode', 'Barcode generator')}
          {tab('indent', 'Indent')}
          {tab('products', 'All products')}
          {tab('gatepass', 'Gate passes')}
          {tab('vendors', 'Vendors')}
          {tab('people', 'People')}
          {tab('plants', 'Plants')}
          {isAdmin && tab('users', 'Manage users')}
          <div className="drawer-foot">
            <span>{profile?.full_name || session.user.email}{isAdmin ? ' · Admin' : ''}</span>
            <button type="button" className="ghost" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </nav>

      {needsUpdate && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for indents, cost and gate passes: run <code>supabase/update-4-indent-gatepass.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && gpReady && vendorReady === false && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for the vendor register: run <code>supabase/update-7-vendors.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && gpReady && vendorReady !== false && !critReady && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for critical products: run <code>supabase/update-8-critical.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && critReady && !openReady && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for opening stock: run <code>supabase/update-9-opening-stock.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && openReady && peopleReady === false && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for the people register: run <code>supabase/update-12-people.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && openReady && peopleReady === true && placesReady === false && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for the place list and Plants screen: run <code>supabase/update-14-places.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && codeReady && extraReady === false && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for more than one barcode per product: run <code>supabase/update-19-extra-barcodes.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && extraReady === true && !lotReady && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for stock value by vendor: run <code>supabase/update-20-stock-by-vendor.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && lotReady && !rackReady && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for stock by rack: run <code>supabase/update-22-stock-by-rack.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && rackReady && !bcRackReady && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for stock of each barcode on each rack: run <code>supabase/update-23-rack-by-barcode.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {loaded && !needsUpdate && !gpReady && (
        <div className="band" style={{ paddingBlock: 12 }}>
          <div className="wrap updnote">Database update needed for stock IN against a gate pass: run <code>supabase/update-6-gatepass-stock-in.sql</code> in Supabase → SQL Editor, then reload this page.</div>
        </div>
      )}

      {view === 'dash' && (
        <Dashboard stock={stock} indents={indents} version={version} say={say}
          onLow={() => go({ view: 'products', prodShow: 'low', prod: null })}
          onCritical={() => go({ view: 'products', prodShow: 'critical', prod: null })}
          onIndents={(t) => { setIndentTab(t); go({ view: 'indent' }); }}
          onProduct={(code) => go({ view: 'products', prodShow: 'all', prod: code }, 'prod')}
          onPlant={(name, range) => { setPlantRange(range); go({ view: 'plants', plant: name }, 'plant'); }} />
      )}

      {view === 'indent' && (
        <Indents stock={stock} indents={indents} loaded={loaded} userId={userId} isAdmin={isAdmin} myName={myName} say={say} tab={indentTab} setTab={setIndentTab} />
      )}

      {view === 'scan' && (
        <>
          <section className="band hero">
            <div className="wrap">
              <div className="top">
                <h1 className="vh">Stock entry</h1>
                <div className="modes" role="group" aria-label="Entry type">
                  <button type="button" className={'in' + (mode === 'in' ? ' on' : '')} aria-pressed={mode === 'in'} onClick={() => { setMode('in'); scanRef.current?.focus(); }}>▼ Stock IN</button>
                  <button type="button" className={'out' + (mode === 'out' ? ' on' : '')} aria-pressed={mode === 'out'} onClick={() => { setMode('out'); scanRef.current?.focus(); }}>▲ Stock OUT</button>
                  {openOn && <button type="button" className={'open' + (mode === 'opening' ? ' on' : '')} aria-pressed={mode === 'opening'} onClick={() => { setMode('opening'); scanRef.current?.focus(); }}>◆ Opening<span className="hide-sm"> stock</span></button>}
                </div>
              </div>
              <div className="scanrow">
                <form className="scanbox" onSubmit={onScanSubmit} action="#" role="search" aria-label="Find product by barcode or name">
                  <svg width="34" height="26" viewBox="0 0 34 26" aria-hidden="true"><g fill="currentColor"><rect x="0" width="3" height="26" /><rect x="5" width="1.5" height="26" /><rect x="9" width="3" height="26" /><rect x="14" width="1.5" height="26" /><rect x="18" width="4" height="26" /><rect x="24" width="1.5" height="26" /><rect x="28" width="2" height="26" /><rect x="32" width="2" height="26" /></g></svg>
                  <span className="modetag" aria-hidden="true" />
                  <input ref={scanRef} type="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go"
                    placeholder="Scan barcode or type product name" aria-label="Barcode or product name"
                    role="combobox" aria-autocomplete="list" aria-controls="scanlist" aria-expanded={sOpen && scanMatches.length > 0}
                    onInput={(e) => { setSq(e.target.value); setSOpen(true); setSHi(-1); }}
                    onKeyDown={onScanKey}
                    onFocus={() => setSOpen(true)}
                    onBlur={() => setTimeout(() => setSOpen(false), 150)} />
                  {sOpen && scanMatches.length > 0 && (
                    <ul id="scanlist" className="drop scandrop" role="listbox" aria-label="Matching products">
                      {scanMatches.map((i, k) => (
                        <li key={i.code} role="option" aria-selected={k === sHi} className={k === sHi ? 'hi' : ''}
                          onMouseDown={(e) => { e.preventDefault(); pickScan(i); }} onMouseEnter={() => setSHi(k)}>
                          <b>{i.name}</b>
                          <span>{i.code}{i.racks ? (i.racks.includes(',') ? ' · Racks ' : ' · Rack ') + i.racks : i.rack_no ? ' · Rack ' + i.rack_no : ''} · Balance {fmt(i.balance)} {i.unit || ''}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </form>
                <button type="button" className="cambtn" onClick={() => setCamera((c) => !c)}>📷 {camera ? 'Close camera' : 'Scan with camera'}</button>
              </div>
              {camera && <CameraScanner onResult={onCamResult} onClose={closeCam} />}
            </div>
          </section>

          {unknown && !current && (
            <section id="slip" className="band slipband">
              <div className="wrap">
                <LinkBarcode key={unknown} barcode={unknown} stock={stock} say={say}
                  onNew={() => { const c = unknown; setUnknown(null); openEntry(c); }}
                  onLinked={(code) => { const b = unknown; setUnknown(null); afterChange(['stock']); openEntry(code, b); }}
                  onCancel={closeEntry} />
              </div>
            </section>
          )}

          {current && (
            <section id="slip" className="band slipband">
              <div className="wrap">
                <EntryForm
                  key={current + mode + (preset?.gp || '')}
                  codeReady={codeReady}
                  lotReady={lotReady}
                  rackReady={rackReady}
                  bcRackReady={bcRackReady}
                  scanned={scannedAs}
                  code={current}
                  mode={mode}
                  racks={racks}
                  item={byCode[current]}
                  userId={userId}
                  onSaved={(msg) => { say(msg); closeEntry(); afterChange(['stock', 'log', 'indents', 'gp', 'vendors', 'people', 'places', 'plants']); }}
                  onCancel={closeEntry}
                  onSwitchIn={() => setMode('in')}
                  designations={designations}
                  pendingIndents={pendingIndents}
                  gpReady={gpReady}
                  gatePasses={gatePasses}
                  gpLines={gpLines}
                  preset={mode === 'in' ? preset : null}
                  vendors={vendors}
                  vendorProducts={vendorProducts}
                  critReady={critReady}
                  openReady={openReady}
                  people={people}
                  peopleReady={peopleReady === true}
                  places={places}
                  placesReady={placesReady === true}
                />
              </div>
            </section>
          )}

          <section className="band">
            <div className="wrap">
              <div className="head">
                <h2>Entered this session <span className="count">{fmt(sessionMoves.length)}</span></h2>
              </div>
              {!loaded ? <div className="empty">Loading…</div>
                : !sessionMoves.length ? <div className="empty">No entries yet in this session.</div>
                : (
                  <div className="scroll">
                    <table className="stack">
                      <thead><tr><th>When</th><th>Type</th><th>Item</th><th>Barcode</th><th className="num">Qty</th><th className="num">Rate</th><th>Vendor / Issued to</th><th>Plant / Place</th><th>Invoice / Gate pass</th><th>Rack</th></tr></thead>
                      <tbody>
                        {sessionMoves.map((m) => (
                          <tr key={m.id} className={editReady ? 'click' : undefined}
                            tabIndex={editReady ? 0 : undefined}
                            aria-label={editReady ? 'Open entry: ' + (m.items?.name || m.code) + ', ' + when(m.created_at) : undefined}
                            onClick={editReady ? (e) => openLogRow(e, m) : undefined}
                            onKeyDown={editReady ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setEditing(m); } } : undefined}>
                            <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                            <td data-l="Type"><span className={'pill ' + typePill(m)}>{typeLabel(m)}</span></td>
                            <td data-l="Item">{m.items?.name || m.code}{m.edit_count > 0 && <span className="edtag">Edited</span>}{m.indents?.indent_no && <div className="note">Indent {m.indents.indent_no}</div>}{m.gate_pass_id && <div className="note">Back on gate pass {gpNo[m.gate_pass_id] || ''}</div>}{m.note && <div className="note">{m.note}</div>}</td>
                            <td data-l="Barcode" style={{ whiteSpace: 'nowrap' }}>{m.scanned_barcode || m.code}</td>
                            <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                            <td data-l="Rate" className="num">{m.cost != null ? rs(m.cost) : ''}</td>
                            <td data-l="Vendor / Issued to">{m.party}{m.designation && <div className="note">{m.designation}</div>}</td>
                            <td data-l="Plant / Place">{m.plant}{m.place && <div className="note">{m.place}</div>}</td>
                            <td data-l="Invoice / Gate pass">{m.doc_no}{gpOf(m) && <span className="note"> {gpOf(m).no}</span>}</td>
                            <td data-l="Rack">{m.rack_no}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </div>
          </section>
        </>
      )}

      {view === 'log' && (
        <section className="band">
          <div className="wrap">
            <div className="head">
              <h2>Movement log</h2>
              <div className="tools">
                <select aria-label="Filter log" value={lf} onChange={(e) => setLf(e.target.value)}>
                  <option value="">All entries</option><option value="in">IN only</option><option value="out">OUT only</option>{openReady && <option value="opening">Opening stock only</option>}<option value="today">Today only</option>
                </select>
                <select aria-label="Filter by rack" value={rf} onChange={(e) => setRf(e.target.value)}>
                  <option value="">All racks</option>
                  {racks.map((r) => <option key={r} value={r}>Rack {r}</option>)}
                </select>
                <button type="button" onClick={exportLog}>Download CSV</button>
              </div>
            </div>
            {!needsUpdate && (
              <div className={'selbar gpbar' + (gpSel.size ? ' active' : '')}>
                {gpSel.size ? (
                  <>
                    <b>{gpSel.size} stock OUT {gpSel.size > 1 ? 'entries' : 'entry'} selected</b>
                    <input placeholder="Note (optional)" aria-label="Gate pass note" value={gpNote} onChange={(e) => setGpNote(e.target.value)} />
                    <button type="button" className="primary sm out-btn" disabled={gpBusy} onClick={createGatePass}>{gpBusy ? 'Creating…' : 'Create gate pass'}</button>
                    <button type="button" className="sm" onClick={() => setGpSel(new Set())}>Clear</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="sm" onClick={selectTodayOuts}>Select today&apos;s OUT entries</button>
                  </>
                )}
              </div>
            )}
            {!loaded ? <div className="empty">Loading log…</div>
              : !shownMoves.length ? <div className="empty">No entries yet.</div>
              : (
                <div className="scroll">
                  <table className="stack">
                    <thead><tr>{!needsUpdate && <th><span className="vh">Gate pass</span></th>}<th>When</th><th>Type</th><th>Item</th><th>Barcode</th><th className="num">Qty</th><th className="num">Rate</th><th>Vendor / Issued to</th><th>Plant / Place</th><th>Invoice / Gate pass</th><th>Rack</th><th>By</th>{!editReady && isAdmin && <th />}</tr></thead>
                    <tbody>
                      {shownMoves.map((m) => { const gp = gpOf(m); return (
                        <tr key={m.id} className={(gpSel.has(m.id) ? 'sel' : '') + (editReady ? ' click' : '')}
                          tabIndex={editReady ? 0 : undefined}
                          aria-label={editReady ? 'Open entry: ' + (m.items?.name || m.code) + ', ' + when(m.created_at) : undefined}
                          onClick={editReady ? (e) => openLogRow(e, m) : undefined}
                          onKeyDown={editReady ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setEditing(m); } } : undefined}>
                          {!needsUpdate && <td data-l="Gate pass" className="nopen">{m.type === 'out' && !gp && <input type="checkbox" aria-label={'Add to gate pass: ' + (m.items?.name || m.code)} checked={gpSel.has(m.id)} onChange={() => toggleGp(m.id)} />}</td>}
                          <td data-l="When" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                          <td data-l="Type"><span className={'pill ' + typePill(m)}>{typeLabel(m)}</span></td>
                          <td data-l="Item">{m.items?.name || m.code}{m.edit_count > 0 && <span className="edtag">Edited</span>}{m.indents?.indent_no && <div className="note">Indent {m.indents.indent_no}</div>}{m.gate_pass_id && <div className="note">Back on gate pass {gpNo[m.gate_pass_id] || ''}</div>}{m.note && <div className="note">{m.note}</div>}</td>
                          <td data-l="Barcode" style={{ whiteSpace: 'nowrap' }}>{m.scanned_barcode || m.code}</td>
                          <td data-l="Qty" className="num">{fmt(m.qty)} {m.items?.unit}</td>
                          <td data-l="Rate" className="num">{m.cost != null ? rs(m.cost) : ''}</td>
                          <td data-l="Vendor / Issued to">{m.party}{m.designation && <div className="note">{m.designation}</div>}</td>
                          <td data-l="Plant / Place">{m.plant}{m.place && <div className="note">{m.place}</div>}</td>
                          <td data-l="Invoice / Gate pass">{m.doc_no}{m.gate_pass_id && <button type="button" className="linkbtn" onClick={() => openGatePass(m.gate_pass_id)} title="Open this gate pass">{gpNo[m.gate_pass_id] || 'Gate pass'} ↗</button>}{gp && <button type="button" className="linkbtn" onClick={() => printGatePass(gp.id)} title="Download this gate pass again">{gp.no} ⤓</button>}{gp && <button type="button" className="linkbtn" onClick={() => printGatePass(gp.id, 'slip')} title="Print on the 3-inch printer">🖨</button>}</td>
                          <td data-l="Rack">{m.rack_no}</td>
                          <td data-l="By">{m.profiles?.full_name}</td>
                          {!editReady && isAdmin && <td><button type="button" className="sm danger" onClick={() => removeMove(m.id)}>{armed === m.id ? 'Confirm remove' : 'Remove'}</button></td>}
                        </tr>
                      ); })}
                    </tbody>
                  </table>
                </div>
              )}
            <p className="note">Showing the latest 300 entries. Download CSV gives the full history.</p>
          </div>
        </section>
      )}

      {view === 'products' && <Products key={prodShow} initialShow={prodShow} stock={stock} extrasOf={extrasOf} extraReady={extraReady === true} onBarcodes={() => afterChange(['stock'])} racks={racks} loaded={loaded} isAdmin={isAdmin} onEntry={entryFromProducts} say={say}
        openReady={openReady} openOn={openOn} lotReady={lotReady} rackReady={rackReady} bcRackReady={bcRackReady} onRackMoved={() => afterChange(['stock'])} userId={userId} indents={indents} onIndentsMade={() => afterChange(['indents'])}
        openId={nav.prod} setOpenId={(c) => (c == null ? closeDetail('prod') : go({ prod: c }, 'prod'))} />}
      {view === 'barcode' && <BarcodeGen stock={stock} say={say} />}
      {view === 'gatepass' && (
        <GatePasses gatePasses={gatePasses} gpLines={gpLines} loaded={gpLoaded} ready={gpReady || !loaded}
          openId={gpOpen} setOpenId={(id) => (id == null ? closeDetail('gp') : go({ gp: id }, 'gp'))} onPdf={printGatePass} say={say}
          onReceive={(code, id) => entryFromProducts(code, 'in', { gp: id })} />
      )}
      {view === 'vendors' && (
        <Vendors vendors={vendors} vendorProducts={vendorProducts} stock={stock} loaded={vLoaded} ready={vendorReady !== false}
          isAdmin={isAdmin} openId={vendorOpen} setOpenId={(id) => (id == null ? closeDetail('vendor') : go({ vendor: id }, 'vendor'))} say={say} />
      )}
      {view === 'people' && (
        <People people={people} loaded={pLoaded} ready={peopleReady !== false} isAdmin={isAdmin}
          openId={nav.person} setOpenId={(id) => (id == null ? closeDetail('person') : go({ person: id }, 'person'))}
          onGatePass={openGatePass} say={say} />
      )}
      {view === 'plants' && (
        <Plants plants={plants} places={places} people={people} loaded={plantsLoaded} ready={placesReady !== false} isAdmin={isAdmin}
          openName={nav.plant} setOpenName={(n) => { setPlantRange(null); if (n == null) closeDetail('plant'); else go({ plant: n }, 'plant'); }}
          initialRange={plantRange}
          onGatePass={openGatePass} say={say} />
      )}
      {view === 'users' && isAdmin && (
        <>
          {openReady && (
            <section className="band" style={{ paddingBottom: 0 }}>
              <div className="wrap">
                <div className="setting">
                  <div>
                    <h3>Opening stock entry</h3>
                    <p className="note">{openOn ? `ON · ${fmt(openDone)} of ${fmt(stock.length)} products done` : 'OFF'}</p>
                  </div>
                  <button type="button" className={openOn ? '' : 'primary'} disabled={openBusy} onClick={() => setOpening(!openOn)}>
                    {openBusy ? 'Saving…' : openOn ? 'Switch OFF' : 'Switch ON'}
                  </button>
                </div>
              </div>
            </section>
          )}
          <AdminUsers myId={userId} />
        </>
      )}

      {editing && (
        <EditMove move={editing} gpNo={gpNo} isAdmin={isAdmin} userId={userId} racks={racks} onClose={() => setEditing(null)}
          onDone={(text) => { setEditing(null); say(text); afterChange(['stock', 'log', 'indents', 'gp', 'vendors', 'people', 'places', 'plants']); }} />
      )}
      {toast && <div className={'toast' + (toast.bad ? ' bad' : '')} role="status" onClick={() => setToast(null)}>{toast.text}</div>}
    </div>
  );
}
