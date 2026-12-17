'use client';

import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { CATEGORIES, UNITS, PLANTS, fmt, rs, longDate } from '@/lib/format';
import Combo from './Combo';

export default function EntryForm({ code, mode, item, userId, onSaved, onCancel, onSwitchIn, designations = [], pendingIndents = [], gpReady = false, lotReady = false, scanned = null, gatePasses = [], gpLines = [], preset = null, vendors = [], vendorProducts = [], critReady = false, openReady = false, people = [], peopleReady = false, places = [], placesReady = false, racks = [], codeReady = false, rackReady = false, bcRackReady = false }) {
  // Opening stock: stock already in the store, saved as a Stock IN marked "opening" (no indent, gate pass or vendor)
  const isOpen = mode === 'opening';
  const isIn = mode === 'in' || isOpen;
  const isBuy = mode === 'in'; // a real Stock IN (purchase or gate pass return)
  // A registered product must come in against an indent or a gate pass; a new product must come in against an indent
  const mustLink = isBuy && !!item && gpReady;
  const needIndent = isBuy && !item;
  const [f, setF] = useState({
    name: '', unit: 'pcs', category: '', min_stock: '',
    qty: '', party: '', designation: '', plant: '', place: '', doc_no: '', rack_no: item?.rack_no || '', note: '',
    cost: item?.last_cost != null ? String(item.last_cost) : '', indent: '',
    against: preset?.gp ? 'gp' : '', gp: preset?.gp ? String(preset.gp) : '',
    critical: !!item?.critical,
    product_code: item?.product_code || '',
    personId: '', asNew: false, // Stock OUT: person picked from the people register
    fromRack: '', // Stock OUT: rack the goods are taken from ('-' = stock without a rack number)
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [prevOpen, setPrevOpen] = useState(null); // who entered this product's opening stock
  const first = useRef(null);
  // Before update 22: one opening entry per product. After: one per barcode per rack.
  const openDone = isOpen && item && item.opening_qty != null && !rackReady;
  const [rackStock, setRackStock] = useState(null); // Stock OUT: stock on each rack
  const [lotRacks, setLotRacks] = useState(null);   // Stock OUT: racks of the scanned barcode's lots with stock left
  const [otherCodes, setOtherCodes] = useState([]); // Stock OUT (update 23): other barcodes of this product with stock
  const [openings, setOpenings] = useState([]);    // opening stock already entered for this product
  const NO_RACK = '-';
  const rackName = (r) => (r ? 'Rack ' + r : 'No rack number');
  const rackLow = (r) => (r ? 'rack ' + r : 'stock without a rack number');
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  useEffect(() => { first.current?.focus(); }, [code, mode]);

  useEffect(() => {
    if (!rackReady || !item || mode !== 'out') return;
    const byQty = (a, b) => Number(b.qty) - Number(a.qty) || String(a.rack_no || '').localeCompare(String(b.rack_no || ''), undefined, { numeric: true });
    if (bcRackReady) {
      // Update 23: the scanned barcode's own stock on each rack
      const bc = scanned || code;
      supabase.from('rack_barcode_stock').select('barcode, rack_no, qty').eq('code', code).gt('qty', 0)
        .then(({ data, error }) => {
          const rows = error ? [] : data;
          setRackStock(rows.filter((r) => r.barcode === bc).map((r) => ({ rack_no: r.rack_no, qty: r.qty })).sort(byQty));
          setOtherCodes([...new Set(rows.filter((r) => r.barcode !== bc).map((r) => r.barcode))]);
          setLotRacks(new Set());
        });
      return;
    }
    supabase.from('rack_stock').select('rack_no, qty').eq('code', code).gt('qty', 0)
      .then(({ data, error }) => {
        const list = error ? [] : [...data].sort((a, b) => Number(b.qty) - Number(a.qty) || String(a.rack_no || '').localeCompare(String(b.rack_no || ''), undefined, { numeric: true }));
        setRackStock(list);
      });
    supabase.from('lot_balance').select('rack_no, left_qty').eq('code', code).eq('barcode', scanned || code).gt('left_qty', 0)
      .then(({ data, error }) => setLotRacks(error ? new Set() : new Set(data.map((l) => l.rack_no || NO_RACK))));
  }, [rackReady, bcRackReady, code, mode, item?.balance, scanned]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!rackReady || !item || !isOpen) return;
    supabase.from('movements').select('id, qty, cost, rack_no, scanned_barcode, created_at, profiles(full_name)')
      .eq('code', code).eq('is_opening', true).order('created_at')
      .then(({ data }) => setOpenings(data || []));
  }, [rackReady, code, isOpen, item?.opening_qty]); // eslint-disable-line react-hooks/exhaustive-deps
  // Stock OUT rack: taken without asking when it is clear. Racks with stock of the scanned barcode
  // are the choices (all racks with stock if that barcode has none left); with only one choice
  // that holds enough for the quantity, that rack is used. Otherwise the rack is asked.
  const rackPool = bcRackReady ? rackStock : rackStock && lotRacks ? (() => {
    const mine = rackStock.filter((r) => lotRacks.has(r.rack_no || NO_RACK));
    return mine.length ? mine : rackStock;
  })() : null;
  const qtyN = Number(f.qty);
  const autoRack = rackPool && rackPool.length === 1 && !(qtyN > Number(rackPool[0].qty)) ? rackPool[0] : null;
  const noBcStock = bcRackReady && !!rackPool && rackPool.length === 0;   // scanned barcode has no stock on any rack
  const askRack = rackReady && !!rackPool && !autoRack && !noBcStock;
  const rackSel = autoRack || (rackStock ? rackStock.find((r) => (r.rack_no || NO_RACK) === f.fromRack) || null : null);
  const thisBarcode = scanned || code;
  const openHere = (r) => openings.find((o) => (o.scanned_barcode || code) === thisBarcode && (o.rack_no || '').trim().replace(/\s+/g, ' ').toUpperCase() === r) || null;
  useEffect(() => {
    if (!openDone) return;
    supabase.from('movements').select('qty, cost, created_at, profiles(full_name)').eq('code', code).eq('is_opening', true).limit(1)
      .then(({ data }) => setPrevOpen(data?.[0] || null));
  }, [openDone, code]);

  // Pending indents: this product first, then new-product indents, then the rest
  const mine = pendingIndents.filter((i) => i.code === code);
  const fresh = pendingIndents.filter((i) => !i.code);
  const others = pendingIndents.filter((i) => i.code && i.code !== code);
  const ind = pendingIndents.find((i) => String(i.id) === f.indent) || null;
  const wrongIndent = ind && ind.code && ind.code !== code;
  const useIndent = isBuy && f.against !== 'gp';
  const useGp = isBuy && gpReady && !!item && f.against === 'gp';

  // Gate passes this product went out on, with some quantity still to come back
  const gpById = Object.fromEntries(gatePasses.map((g) => [String(g.id), g]));
  const gpOpen = gpLines
    .filter((l) => l.code === code && Number(l.out_qty) > Number(l.in_qty) && gpById[String(l.gate_pass_id)])
    .map((l) => ({ ...gpById[String(l.gate_pass_id)], line: l, left: Number(l.out_qty) - Number(l.in_qty) }))
    .sort((a, b) => b.id - a.id);
  const gpSel = useGp ? gpOpen.find((g) => String(g.id) === f.gp) || null : null;

  // Search-box options
  const indentOpt = (grp) => (i) => ({ key: i.id, group: grp, label: `${i.indent_no} - ${i.product_name}`, sub: `${fmt(i.pending_qty)} ${i.unit} pending · ${longDate(i.created_at)}`, search: i.code || '', exact: [i.indent_no] });
  const indentOptions = [...mine.map(indentOpt('For this product')), ...fresh.map(indentOpt('New products')), ...others.map(indentOpt('Other products'))];
  const gpOptions = gpOpen.map((g) => ({
    key: g.id, label: `${g.gp_no}${g.issued_to ? ' · ' + g.issued_to : ''}`,
    sub: `${longDate(g.created_at)}${g.plants ? ' · ' + g.plants : ''}${g.places ? ' · ' + g.places : ''} · ${fmt(g.left)} ${item?.unit || ''} can come back`,
    search: g.note || '', exact: [g.gp_no],
  }));
  // Vendors: those who supplied this product first, then everyone else
  const suppliedHere = new Set(vendorProducts.filter((v) => v.code === code).map((v) => v.vendor_id));
  const rackOptions = [...new Set([item?.rack_no, ...racks].filter(Boolean).map((r) => String(r).trim().toUpperCase()))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((r) => ({ key: r, label: r }));
  const vendorOptions = [...vendors].sort((a, b) => (suppliedHere.has(b.id) - suppliedHere.has(a.id)) || a.name.localeCompare(b.name))
    .map((v) => ({ key: v.id, label: v.name, group: suppliedHere.size ? (suppliedHere.has(v.id) ? 'Supplied this product' : 'Other vendors') : undefined,
      sub: `${fmt(v.product_count)} product${Number(v.product_count) === 1 ? '' : 's'} · ${fmt(v.entries)} stock IN entries` }));
  const normName = (t) => t.trim().replace(/\s+/g, ' ');
  const vendorMatch = vendors.find((v) => v.name.toLowerCase() === normName(f.party).toLowerCase()) || null;

  // Stock OUT: "Issued to" comes from the people register
  const usePeople = peopleReady && mode === 'out';
  const partyN = normName(f.party);
  const desigN = normName(f.designation);
  const findPerson = (t) => { const x = normName(t).toLowerCase(); return x ? people.find((p) => p.name.toLowerCase() === x) || null : null; };
  const picked = usePeople && f.personId ? people.find((p) => String(p.id) === f.personId) || null : null;
  const personMatch = usePeople ? findPerson(f.party) : null;
  const renaming = !!picked && !personMatch && !!partyN && !f.asNew; // the picked person's name was corrected
  const person = personMatch || (renaming ? picked : null);
  const newPerson = usePeople && !!partyN && !person;
  const desigChange = !!person && !!desigN && desigN !== (person.designation || '');
  const personOptions = usePeople ? [...people].sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({
    key: p.id, label: p.name, search: p.designation || '',
    sub: `${p.designation || 'No designation'} · ${fmt(p.out_entries)} stock OUT entr${Number(p.out_entries) === 1 ? 'y' : 'ies'}`,
  })) : [];

  // Stock OUT: place comes from the place register (a new place is added when the entry is saved)
  const placeN = normName(f.place);
  const placeMatch = placeN ? places.find((x) => x.name.toLowerCase() === placeN.toLowerCase()) || null : null;
  const newPlace = placesReady && !!placeN && !placeMatch;
  const usedHere = (x) => !!f.plant && (x.plants || []).includes(f.plant);
  const placeOptions = placesReady ? [...places]
    .sort((a, b) => (usedHere(b) - usedHere(a)) || a.name.localeCompare(b.name, 'en', { numeric: true }))
    .map((x) => ({
      key: x.id, label: x.name, search: (x.plants || []).join(' ') + ' ' + (x.note || ''),
      group: f.plant ? (usedHere(x) ? 'Used for ' + f.plant : 'Other places') : undefined,
      sub: `${(x.plants || []).length ? x.plants.join(', ') + ' · ' : ''}${fmt(x.out_entries)} stock OUT entr${Number(x.out_entries) === 1 ? 'y' : 'ies'}`,
    })) : [];

  function partyText(t) {
    setF((p) => {
      if (!t.trim()) return { ...p, party: t, personId: '', asNew: false }; // box cleared: start fresh
      const m = findPerson(t);
      if (m && String(m.id) !== p.personId) return { ...p, party: t, personId: String(m.id), asNew: false, designation: m.designation || p.designation };
      return { ...p, party: t };
    });
  }
  function pickPerson(o) {
    const m = people.find((x) => String(x.id) === String(o.key));
    if (m) setF((p) => ({ ...p, party: m.name, personId: String(m.id), asNew: false, designation: m.designation || p.designation }));
  }

  function pickAgainst(v) {
    setF((p) => ({ ...p, against: v, indent: v === 'gp' ? '' : p.indent, gp: v === 'indent' ? '' : p.gp }));
  }

  function pickGp(o) {
    const v = o ? String(o.key) : '';
    const g = gpOpen.find((x) => String(x.id) === v);
    setF((p) => ({
      ...p,
      gp: v,
      qty: g && !p.qty ? String(g.left) : p.qty,
      party: g && !p.party.trim() ? (g.issued_to || '') : p.party,
    }));
  }

  // Coming from "Receive back" on a gate pass: fill the quantity once
  useEffect(() => {
    if (preset?.gp && gpSel && !f.qty) setF((p) => ({ ...p, qty: String(gpSel.left), party: p.party || gpSel.issued_to || '' }));
  }, [preset?.gp, gpSel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function pickIndent(o) {
    const v = o ? String(o.key) : '';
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

  // Opening stock already entered for this product: show who entered it, no second entry
  if (openDone) {
    const by = prevOpen?.profiles?.full_name;
    return (
      <div className="slip">
        <div className="k">Opening stock entry</div>
        <h2>{item.name}</h2>
        <div className="code">Barcode {code}{item.rack_no ? ' · Rack ' + item.rack_no : ''}</div>
        <p className="err">
          Opening stock already entered{by ? ' by ' + by : ''} on {longDate(prevOpen?.created_at || item.opening_at)}: {fmt(item.opening_qty)} {item.unit}
          {prevOpen?.cost != null ? ` at ${rs(prevOpen.cost)} per unit` : ''}.
        </p>
        <div className="acts"><button type="button" onClick={onCancel}>Close</button></div>
      </div>
    );
  }

  async function save(e) {
    e.preventDefault();
    setErr('');
    const qty = Number(f.qty);
    if (!item && !f.name.trim()) return setErr('Enter the item name.');
    if (!item && !f.category) return setErr('Choose a category.');
    if (!item && !(Number(f.min_stock) > 0)) return setErr('Enter the low-stock alert level (more than 0).');
    if (!(qty > 0)) return setErr('Enter a quantity greater than zero.');
    if (!isIn && qty > Number(item.balance)) return setErr(`Only ${fmt(item.balance)} ${item.unit} in stock. You can't send out ${fmt(qty)}.`);
    if (!isIn && rackReady && !rackPool) return setErr('Rack stock is still loading. Try again in a moment.');
    if (!isIn && noBcStock) return setErr(`No stock of barcode ${scanned || code} on any rack.${otherCodes.length ? ` Stock of this product is under barcode ${otherCodes.join(', ')}: scan that barcode.` : ''}`);
    if (!isIn && rackReady && !rackSel) return setErr('Choose the rack the goods are taken from.');
    if (!isIn && rackReady && qty > Number(rackSel.qty)) return setErr(`Only ${fmt(rackSel.qty)} ${item.unit}${bcRackReady ? ' of barcode ' + (scanned || code) : ''} on ${rackLow(rackSel.rack_no)}. Take the rest from another rack as a separate entry.`);
    const cost = f.cost.trim() === '' ? null : Number(f.cost);
    if (isIn && !f.rack_no.trim()) return setErr('Enter the rack number.');
    if (isOpen && rackReady && item && openHere(f.rack_no.trim().replace(/\s+/g, ' ').toUpperCase())) return setErr(`Opening stock for rack ${f.rack_no.trim().toUpperCase()} is already entered. Choose another rack, or ask an admin to correct that entry.`);
    if (isBuy && !useGp && !(cost > 0)) return setErr('Enter the cost per unit (more than 0).');
    if (isOpen && !(cost > 0)) return setErr('Enter the cost per unit (more than 0).');
    if (mustLink && !f.against) return setErr('This product is already registered. Choose whether it comes in against an indent or a gate pass.');
    if (mustLink && f.against === 'indent' && !ind) return setErr('Choose the indent.');
    if (needIndent && !ind) return setErr(pendingIndents.length ? 'Choose the indent. A new product must come in against an indent.' : 'There are no pending indents. Create one under Indent first.');
    if (useGp && !gpSel) return setErr(gpOpen.length ? 'Choose the gate pass.' : 'No open gate pass has this product on it. Choose "Indent" instead.');
    if (useGp && qty > gpSel.left) return setErr(`Gate pass ${gpSel.gp_no}: only ${fmt(gpSel.left)} ${item.unit} can come back (${fmt(gpSel.line.out_qty)} went out, ${fmt(gpSel.line.in_qty)} already received).`);
    if (useIndent && wrongIndent) return setErr(`Indent ${ind.indent_no} is for ${ind.product_name}, not this barcode. Choose another indent${needIndent || mustLink ? '' : ' or "No indent"'}.`);
    if (usePeople && !partyN) return setErr('Enter or pick the person the stock is issued to.');
    if (usePeople && !desigN) return setErr(`Enter the designation of ${partyN}.`);
    if (!isIn && !f.plant) return setErr('Choose the plant name.');

    setBusy(true);
    const rack = f.rack_no.trim().toUpperCase() || null;
    const pcode = f.product_code.trim();
    let unit = item?.unit;
    let name = item?.name;
    if (!item) {
      unit = f.unit;
      name = f.name.trim();
      const { error } = await supabase.from('items').insert({
        code, name, unit, category: f.category, rack_no: rack, min_stock: Number(f.min_stock) || 0, created_by: userId,
        ...(codeReady && pcode ? { product_code: pcode } : {}),
      });
      if (error && error.code !== '23505') { setBusy(false); return setErr('Could not save the item: ' + error.message); }
    }
    const { error } = await supabase.from('movements').insert({
      code, type: isOpen ? 'in' : mode, qty,
      ...(isOpen ? { is_opening: true } : {}),
      party: (isIn && !useGp && vendorMatch ? vendorMatch.name : normName(f.party)) || null,
      designation: isIn ? null : f.designation.trim() || null,
      ...(usePeople ? { person_id: renaming ? picked.id : null } : {}), // the database finds or adds the person by name
      plant: isIn ? null : f.plant || null,
      place: isIn ? null : (placeMatch ? placeMatch.name : placeN) || null,
      cost: isIn && !useGp ? cost : null, // OUT and gate pass returns are valued at the last cost by the database
      indent_id: useIndent && ind ? ind.id : null,
      ...(lotReady ? { scanned_barcode: scanned || code } : {}), // which barcode was scanned: decides whose stock goes out
      ...(gpReady ? { gate_pass_id: useGp ? gpSel.id : null } : {}),
      doc_no: isIn ? f.doc_no.trim() || null : null,
      // OUT: the rack it is taken from (before update 22: the item's rack, quietly, for the rack filter)
      rack_no: isIn ? rack : rackReady ? rackSel.rack_no || null : item?.rack_no || null,
      note: f.note.trim() || null,
      created_by: userId,
    });
    // Critical flag: save it only when it changed (stock entry is already saved, so a failure here is just a warning)
    let critMsg = '';
    if (!error && critReady && f.critical !== !!item?.critical) {
      const { error: ce } = await supabase.rpc('set_item_critical', { p_code: code, p_critical: f.critical });
      critMsg = ce ? ' · Could not update the critical mark: ' + ce.message : f.critical ? ' · Marked as critical' : ' · Critical mark removed';
    }
    // Product code (optional): save it when it was typed or changed on a registered product
    if (!error && codeReady && isIn && item && pcode && pcode !== (item.product_code || '')) {
      const { error: pe } = await supabase.rpc('set_item_product_code', { p_code: code, p_product_code: pcode });
      critMsg += pe ? ' · Could not update the product code: ' + pe.message : ' · Product code ' + pcode + ' saved';
    }
    setBusy(false);
    if (error) {
      if (/Not enough stock/.test(error.message)) return setErr(error.message + '. Someone may have just issued this item.');
      if (/rack/i.test(error.message)) return setErr(error.message.replace(/\.?$/, '.'));
      if (/Indent/.test(error.message)) return setErr(error.message + '. Choose another indent.');
      if (/[Gg]ate pass|already registered|[Oo]pening stock/.test(error.message)) return setErr(error.message.replace(/\.?$/, '.'));
      return setErr('Could not save: ' + error.message);
    }
    let tail = '';
    if (useGp) {
      const left = gpSel.left - qty;
      tail = left === 0 ? ` · Gate pass ${gpSel.gp_no}: all received back` : ` · Gate pass ${gpSel.gp_no}: ${fmt(left)} still to come back`;
    } else if (useIndent && ind) {
      const left = Number(ind.pending_qty) - qty;
      tail = left === 0 ? ` · Indent ${ind.indent_no} completed` : left > 0 ? ` · Indent ${ind.indent_no}: ${fmt(left)} still pending` : ` · Indent ${ind.indent_no} moved to Error (${fmt(-left)} extra)`;
    }
    if (usePeople) {
      if (newPerson) tail += ` · ${partyN} added to People`;
      else if (renaming) tail += ` · ${picked.name} renamed to ${partyN}`;
      if (desigChange) tail += ` · Designation updated to ${desigN}`;
    }
    onSaved(`Saved: ${isOpen ? 'Opening stock' : isIn ? 'IN' : 'OUT'} ${fmt(qty)} ${unit} of ${name}${isIn ? ' on rack ' + rack : rackReady && rackSel ? ' from ' + rackLow(rackSel.rack_no) : ''}${tail}${critMsg}`);
  }

  const low = item && item.min_stock > 0 && Number(item.balance) <= Number(item.min_stock);

  return (
    <form className="slip" onSubmit={save} noValidate>
      <div className="k">{isOpen ? 'Opening stock entry' : isIn ? 'Stock IN entry' : 'Stock OUT entry'}</div>
      {item ? (
        <>
          <h2>{item.name}{item.critical && <span className="crittag">Critical</span>}</h2>
          <div className="code">Barcode {code}{item.product_code ? ' · Code ' + item.product_code : ''}{item.category ? ' · ' + item.category : ''}{!isIn && autoRack ? ' · Rack ' + (autoRack.rack_no || 'not given') : item.racks ? (item.racks.includes(',') ? ' · Racks ' : ' · Rack ') + item.racks : item.rack_no ? ' · Rack ' + item.rack_no : ''}</div>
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
          <div className="grid">
            <div className="f full"><label htmlFor="i_name">Item name <i>*</i></label><input id="i_name" ref={first} value={f.name} onChange={set('name')} /></div>
            <div className="f"><label htmlFor="i_cat">Category <i>*</i></label>
              <select id="i_cat" value={f.category} onChange={set('category')}>
                <option value="">Choose…</option>
                {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select></div>
            <div className="f"><label htmlFor="i_unit">Unit</label>
              <select id="i_unit" value={f.unit} onChange={set('unit')}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
            <div className="f"><label htmlFor="i_min">Low-stock alert at <i>*</i></label><input id="i_min" type="number" min="1" step="any" inputMode="decimal" placeholder="e.g. 5" value={f.min_stock} onChange={set('min_stock')} /></div>
          </div>
        </>
      )}

      <div className="grid">
        <div className="f"><label htmlFor="e_qty">Quantity <i>*</i></label>
          <input id="e_qty" ref={item ? first : null} className="big" type="number" min="1" step="any" inputMode="decimal" value={f.qty} onChange={set('qty')} /></div>
        {isIn ? (
          <>
            <div className="f"><label htmlFor="e_rack">Rack number <i>*</i></label><Combo id="e_rack" free options={rackOptions} text={f.rack_no} onText={(t) => setF((p) => ({ ...p, rack_no: t }))} placeholder="Type or pick a rack" />
              {isOpen && rackReady && openings.length > 0 && (
                <div className={'note' + (openHere(f.rack_no.trim().replace(/\s+/g, ' ').toUpperCase()) ? ' warn' : '')}>
                  Opening stock already entered: {openings.map((o) => `${o.rack_no ? 'Rack ' + o.rack_no : 'no rack'} ${fmt(o.qty)} ${item.unit}${(o.scanned_barcode || code) !== code ? ' (barcode ' + o.scanned_barcode + ')' : ''}`).join(' · ')}
                </div>
              )}
            </div>
            {codeReady && <div className="f"><label htmlFor="e_pcode">Product code</label><input id="e_pcode" value={f.product_code} onChange={set('product_code')} /></div>}
            {isOpen ? (<>
              <div className="f"><label htmlFor="e_party">Vendor name</label>
                <Combo id="e_party" free options={vendorOptions} text={f.party} onText={(t) => setF((p) => ({ ...p, party: t }))} placeholder="Type to search vendors" />
                {f.party.trim() && (vendorMatch
                  ? <div className="note">{fmt(vendorMatch.entries)} stock IN entries so far</div>
                  : <div className="note"><span className="newtag">New vendor</span></div>)}
              </div>
              <div className="f"><label htmlFor="e_doc">Invoice / GRN no.</label><input id="e_doc" value={f.doc_no} onChange={set('doc_no')} /></div>
              <div className="f"><label htmlFor="e_cost">Cost per unit (₹) <i>*</i></label>
                <input id="e_cost" type="number" min="0" step="any" inputMode="decimal" placeholder={item?.last_cost != null ? 'Last: ' + rs(item.last_cost) : 'e.g. 125.50'} value={f.cost} onChange={set('cost')} />
                {Number(f.qty) > 0 && Number(f.cost) > 0 && <div className="note">Value {rs(Number(f.qty) * Number(f.cost))}</div>}</div>
            </>) : (<>
            {useGp ? (
              <div className="f"><label htmlFor="e_party">Returned by</label><input id="e_party" value={f.party} onChange={set('party')} /></div>
            ) : (
              <div className="f"><label htmlFor="e_party">Vendor name</label>
                <Combo id="e_party" free options={vendorOptions} text={f.party} onText={(t) => setF((p) => ({ ...p, party: t }))} placeholder="Type to search vendors" />
                {f.party.trim() && (vendorMatch
                  ? <div className="note">{fmt(vendorMatch.entries)} stock IN entries so far</div>
                  : <div className="note"><span className="newtag">New vendor</span></div>)}
              </div>
            )}
            <div className="f"><label htmlFor="e_doc">Invoice / GRN no.</label><input id="e_doc" value={f.doc_no} onChange={set('doc_no')} /></div>
            {!useGp && (
              <div className="f"><label htmlFor="e_cost">Cost per unit (₹) <i>*</i></label>
                <input id="e_cost" type="number" min="0" step="any" inputMode="decimal" placeholder={item?.last_cost != null ? 'Last: ' + rs(item.last_cost) : 'e.g. 125.50'} value={f.cost} onChange={set('cost')} />
                {Number(f.qty) > 0 && Number(f.cost) > 0 && <div className="note">Value {rs(Number(f.qty) * Number(f.cost))}</div>}</div>
            )}

            {mustLink && (
              <div className="f full"><span className="lbl" id="l_against">Received against <i>*</i></span>
                <div className="seg" role="radiogroup" aria-labelledby="l_against">
                  <button type="button" role="radio" aria-checked={f.against === 'indent'} className={f.against === 'indent' ? 'on' : ''} onClick={() => pickAgainst('indent')}>Indent</button>
                  <button type="button" role="radio" aria-checked={f.against === 'gp'} className={f.against === 'gp' ? 'on' : ''} onClick={() => pickAgainst('gp')}>Gate pass{gpOpen.length ? ` (${gpOpen.length} open)` : ''}</button>
                </div>
              </div>
            )}

            {(!mustLink || f.against === 'indent') && (
              <div className={'f' + (mustLink ? ' full' : '')}><label htmlFor="e_ind">Indent{(mustLink || needIndent) && <i> *</i>}</label>
                <Combo id="e_ind" options={indentOptions} value={f.indent} onPick={pickIndent}
                  placeholder={mustLink || needIndent ? 'Type indent no. or product name' : 'No indent (type to search)'} emptyText="No pending indent matches" />
                {ind && !wrongIndent && Number(f.qty) > 0 && (
                  <div className={'note' + (Number(f.qty) > Number(ind.pending_qty) ? ' warn' : '')}>
                    {Number(f.qty) === Number(ind.pending_qty) ? 'Indent will be completed.'
                      : Number(f.qty) < Number(ind.pending_qty) ? `${fmt(Number(ind.pending_qty) - Number(f.qty))} will stay pending on this indent.`
                      : `More than the ${fmt(ind.pending_qty)} pending. It will be saved and the indent moves to Error indents.`}
                  </div>
                )}
                {wrongIndent && <div className="note warn">This indent is for {ind.product_name}, not this barcode.</div>}
                {(mustLink || needIndent) && !pendingIndents.length && <div className="note warn">There are no pending indents. Create one under Indent first.</div>}
              </div>
            )}
            </>)}

            {useGp && (
              <div className="f full"><label htmlFor="e_gp">Gate pass <i>*</i></label>
                {gpOpen.length > 0 ? (
                  <Combo id="e_gp" options={gpOptions} value={f.gp} onPick={pickGp}
                    placeholder="Type gate pass no., person, plant or place" emptyText="No open gate pass with this product matches" />
                ) : <div className="note warn">No open gate pass has this product on it (or everything on it has already come back). Choose &quot;Indent&quot; instead.</div>}
                {gpSel && (
                  <div className={'note' + (Number(f.qty) > gpSel.left ? ' warn' : '')}>
                    Went out on {gpSel.gp_no}: <b>{fmt(gpSel.line.out_qty)} {item.unit}</b> · already received back: {fmt(gpSel.line.in_qty)} · can come back now: <b>{fmt(gpSel.left)}</b>.
                    {Number(f.qty) > gpSel.left ? ' The quantity is more than that.' : ' Valued at the last cost per unit.'}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            {noBcStock && (
              <div className="f"><label>From rack</label>
                <div className="note warn">No stock of barcode {scanned || code} on any rack.{otherCodes.length > 0 && <> Stock is under barcode {otherCodes.join(', ')}.</>}</div>
              </div>
            )}
            {askRack && (
              <div className="f"><label htmlFor="e_from">From rack <i>*</i></label>
                <select id="e_from" value={f.fromRack} onChange={set('fromRack')}>
                  <option value="">Choose…</option>
                  {(bcRackReady ? rackPool : [...rackPool, ...rackStock.filter((r) => !rackPool.includes(r))]).map((r) => <option key={r.rack_no || NO_RACK} value={r.rack_no || NO_RACK}>{rackName(r.rack_no)}: {fmt(r.qty)} {item.unit}</option>)}
                </select>
                {rackSel && qtyN > Number(rackSel.qty) && <div className="note warn">Only {fmt(rackSel.qty)} {item.unit} on this rack.</div>}
              </div>
            )}
            {usePeople ? (
              <div className="f"><label htmlFor="e_party">Issued to (person name) <i>*</i></label>
                <Combo id="e_party" free options={personOptions} text={f.party} onText={partyText} onPick={pickPerson} placeholder="Type to search people" />
                {person && !renaming && <div className="note">{person.designation || 'No designation yet'} · {fmt(person.out_entries)} stock OUT entries so far</div>}
                {renaming && (
                  <div className="note warn">
                    <b>{picked.name}</b> will be renamed to <b>{partyN}</b> everywhere.{' '}
                    <button type="button" className="linkbtn" onClick={() => setF((p) => ({ ...p, asNew: true }))}>Add as a new person instead</button>
                  </div>
                )}
                {newPerson && (
                  <div className="note">
                    <span className="newtag">New person</span>
                    {f.asNew && picked && <>{' · '}<button type="button" className="linkbtn" onClick={() => setF((p) => ({ ...p, asNew: false }))}>Rename {picked.name} instead</button></>}
                  </div>
                )}
              </div>
            ) : (
              <div className="f"><label htmlFor="e_party">Issued to (person name)</label><input id="e_party" value={f.party} onChange={set('party')} /></div>
            )}
            <div className="f"><label htmlFor="e_desig">Designation{usePeople && <i> *</i>}</label>
              <input id="e_desig" list="dl_desig" placeholder="e.g. Fitter, Supervisor" value={f.designation} onChange={set('designation')} />
              <datalist id="dl_desig">{designations.map((d) => <option key={d} value={d} />)}</datalist>
              {desigChange && <div className="note warn">{person.name}&apos;s designation will change from {person.designation || 'none'} to <b>{desigN}</b>.</div>}
            </div>
            <div className="f"><label htmlFor="e_plant">Plant name <i>*</i></label>
              <select id="e_plant" value={f.plant} onChange={set('plant')}>
                <option value="">Choose…</option>
                {PLANTS.map((p) => <option key={p}>{p}</option>)}
              </select></div>
            <div className="f"><label htmlFor="e_place">Place</label>
              {placesReady ? (
                <>
                  <Combo id="e_place" free options={placeOptions} text={f.place} onText={(t) => setF((p) => ({ ...p, place: t }))} placeholder="Type to search places" />
                  {newPlace && <div className="note"><span className="newtag">New place</span></div>}
                </>
              ) : (
                <input id="e_place" placeholder="e.g. Line 2, Packing hall" value={f.place} onChange={set('place')} />
              )}
            </div>
          </>
        )}
        <div className="f full"><label htmlFor="e_note">Remarks</label><input id="e_note" value={f.note} onChange={set('note')} /></div>
        {critReady && (
          <div className="f full">
            <label className="chk" htmlFor="e_crit">
              <input id="e_crit" type="checkbox" checked={f.critical} onChange={(e) => setF((p) => ({ ...p, critical: e.target.checked }))} />
              <span>Critical product</span>
            </label>
          </div>
        )}
      </div>
      {err && <p className="err">{err}</p>}
      <div className="acts">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : isOpen ? 'Save opening stock' : `Save ${isIn ? 'IN' : 'OUT'} entry`}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
