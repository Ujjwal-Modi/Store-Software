'use client';

import { useEffect, useRef, useState } from 'react';

// One search box: type, a list drops down, pick with mouse or arrow keys + Enter.
//   Pick mode (default): `value` is the chosen option's key; typing clears the choice.
//   Free mode (free=true): the text itself is the value (parent keeps it in `text`/`onText`);
//   the list only suggests, anything typed is allowed.
// options: [{ key, label, sub?, group?, search? }]
export default function Combo({ id, options, value = '', onPick, text, onText, free = false, placeholder, max = 60, emptyText = 'No match', ariaLabel, inputRef }) {
  const sel = free ? null : options.find((o) => String(o.key) === String(value)) || null;
  const [q, setQ] = useState(sel ? sel.label : '');
  const [open, setOpen] = useState(false);
  const start = free ? -1 : 0; // free text: Enter keeps what was typed unless an option was arrowed to
  const [hi, setHi] = useState(start);
  const listRef = useRef(null);
  const typed = free ? text || '' : q;

  // Choice changed from outside (preset, cleared): show it in the box
  useEffect(() => {
    if (free) return;
    if (sel) setQ(sel.label);
    else if (value === '' || value == null) setQ((t) => (options.some((o) => o.label === t) ? '' : t));
  }, [value, sel?.label]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every typed word must appear somewhere in the option. A chosen option shows the full list.
  const words = (sel && q === sel.label ? '' : typed).toLowerCase().split(/\s+/).filter(Boolean);
  const hay = (o) => (o._h ||= [o.label, o.sub, o.search].filter(Boolean).join(' ').toLowerCase());
  const matches = options.filter((o) => words.every((w) => hay(o).includes(w))).slice(0, max);

  useEffect(() => {
    listRef.current?.querySelector('li.hi')?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  function pick(o) {
    if (free) onText(o.label);
    else setQ(o.label);
    onPick?.(o);
    setOpen(false);
  }

  function change(e) {
    const t = e.target.value;
    if (free) onText(t);
    else { setQ(t); if (sel) onPick?.(null); }
    setOpen(true);
    setHi(start);
  }

  function key(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, matches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, start)); }
    else if (e.key === 'Enter' && open && matches[hi]) { e.preventDefault(); pick(matches[hi]); }
    else if (e.key === 'Escape') setOpen(false);
  }

  function blur() {
    setTimeout(() => setOpen(false), 150);
    // Pick mode: typed exactly one option's name (e.g. "GP-00012") counts as choosing it
    if (!free && !sel && q.trim()) {
      const t = q.trim().toLowerCase();
      const exact = options.filter((o) => o.label.toLowerCase() === t || (o.exact || []).some((x) => String(x).toLowerCase() === t));
      if (exact.length === 1) pick(exact[0]);
    }
  }

  let lastGroup;
  return (
    <div className="cbx">
      <input id={id} ref={inputRef} type="search" autoComplete="off" role="combobox" aria-label={ariaLabel}
        aria-expanded={open && matches.length > 0} aria-controls={id + '_list'} aria-autocomplete="list"
        placeholder={placeholder} value={typed}
        onChange={change} onFocus={() => { setOpen(true); setHi(start); }} onClick={() => setOpen(true)} onBlur={blur} onKeyDown={key} />
      {open && (
        <ul id={id + '_list'} ref={listRef} className="drop" role="listbox">
          {matches.length === 0 ? (
            !free && <li className="none" aria-disabled="true">{emptyText}</li>
          ) : matches.map((o, k) => {
            const head = o.group && o.group !== lastGroup;
            lastGroup = o.group;
            return [
              head && <li key={'g' + o.group} className="grp" role="presentation">{o.group}</li>,
              <li key={o.key} role="option" aria-selected={k === hi} className={(k === hi ? 'hi' : '') + (sel && sel.key === o.key ? ' chosen' : '')}
                onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setHi(k)}>
                <b>{o.label}</b>{o.sub && <span>{o.sub}</span>}
              </li>,
            ];
          })}
        </ul>
      )}
    </div>
  );
}
