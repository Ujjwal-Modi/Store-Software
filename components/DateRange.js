'use client';

import { useEffect, useRef, useState } from 'react';
import { ymd, longDate } from '@/lib/format';

const WEEK = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const monthName = (y, m) => new Date(y, m, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

// One calendar: click the start day, then the end day. Clicking the same day twice picks that one day.
// "All" picks the first stock entry to today.
export default function DateRange({ from, to, firstDay, onChange }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(null); // first click, waiting for the second
  const [hover, setHover] = useState(null);
  const [view, setView] = useState(() => { const d = new Date(to + 'T00:00:00'); return [d.getFullYear(), d.getMonth()]; });
  const box = useRef(null);
  const today = ymd(new Date());

  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (!box.current?.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  function toggle() {
    if (open) return close();
    const d = new Date(to + 'T00:00:00');
    setView([d.getFullYear(), d.getMonth()]);
    setOpen(true);
  }
  function close() { setOpen(false); setStart(null); setHover(null); }

  function pick(day) {
    if (!start) return setStart(day);
    onChange(day < start ? [day, start] : [start, day]);
    close();
  }

  function all() {
    onChange([firstDay && firstDay < today ? firstDay : today, today]);
    close();
  }

  function move(n) {
    setView(([y, m]) => { const d = new Date(y, m + n, 1); return [d.getFullYear(), d.getMonth()]; });
  }

  // Days shown: the range being picked (with hover preview), or the current range
  const [a, b] = start ? [start, hover || start].sort() : [from, to];

  const [y, m] = view;
  const lead = (new Date(y, m, 1).getDay() + 6) % 7; // Monday first
  const count = new Date(y, m + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => ymd(new Date(y, m, i + 1)))];
  const nextDisabled = ymd(new Date(y, m + 1, 1)) > today;

  const label = from === to ? longDate(from + 'T00:00:00') : `${longDate(from + 'T00:00:00')} – ${longDate(to + 'T00:00:00')}`;

  return (
    <div className="dr" ref={box}>
      <button type="button" className="drbtn" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
        {label}
      </button>
      {open && (
        <div className="drpop" role="dialog" aria-label="Choose dates">
          <div className="drhead">
            <button type="button" className="sm" onClick={() => move(-1)} aria-label="Previous month">‹</button>
            <b>{monthName(y, m)}</b>
            <button type="button" className="sm" onClick={() => move(1)} disabled={nextDisabled} aria-label="Next month">›</button>
          </div>
          <div className="drgrid" onMouseLeave={() => setHover(null)}>
            {WEEK.map((w) => <span key={w} className="dw">{w}</span>)}
            {cells.map((d, k) => d === null ? <span key={'e' + k} /> : (
              <button key={d} type="button" disabled={d > today}
                className={'dd' + (d >= a && d <= b ? ' in' : '') + (d === a ? ' s' : '') + (d === b ? ' e' : '') + (d === today ? ' t' : '')}
                onClick={() => pick(d)} onMouseEnter={() => start && setHover(d)} aria-label={longDate(d + 'T00:00:00')} aria-pressed={d >= a && d <= b}>
                {Number(d.slice(8))}
              </button>
            ))}
          </div>
          <div className="drfoot">
            <span className="note">{start ? `From ${longDate(start + 'T00:00:00')}` : ''}</span>
            <button type="button" className="sm primary" onClick={all}>All</button>
          </div>
        </div>
      )}
    </div>
  );
}
