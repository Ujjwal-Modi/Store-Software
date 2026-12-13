'use client';

import { useState } from 'react';
import { dayLabel, rs, rsShort } from '@/lib/format';

// One-series bar chart by date. data: [{ day: 'YYYY-MM-DD', value }]
export default function BarChart({ data, tone = 'in', label, showTotal = true }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(0, ...data.map((d) => d.value));
  const top = niceTop(max);
  const every = Math.max(1, Math.ceil(data.length / 10)); // at most ~10 date labels
  const total = data.reduce((s, d) => s + d.value, 0);

  if (!data.length) return <div className="empty">No dates in this range.</div>;

  return (
    <figure className={'chart tone-' + tone} aria-label={label}>
      <div className="plot">
        <div className="yax" aria-hidden="true">
          <span>{rsShort(top)}</span><span>{rsShort(top / 2)}</span><span>₹0</span>
        </div>
        <div className="bars" onMouseLeave={() => setHover(null)} style={{ minWidth: data.length * 10 }}>
          <div className="gl" style={{ top: 0 }} /><div className="gl" style={{ top: '50%' }} />
          {data.map((d, k) => (
            <div key={d.day} className={'col' + (hover === k ? ' on' : '')} onMouseEnter={() => setHover(k)} onFocus={() => setHover(k)} onBlur={() => setHover(null)}
              tabIndex={0} aria-label={`${dayLabel(d.day)}: ${rs(d.value)}`}>
              <div className="bb" style={{ height: top ? `${(d.value / top) * 100}%` : 0 }} />
              {hover === k && (
                <div className={'tip' + (k > data.length * 0.6 ? ' left' : '')} role="tooltip">
                  <b>{rs(d.value)}</b><span>{dayLabel(d.day)}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="xax" aria-hidden="true">
        <span className="ysp" />
        <div className="xl" style={{ minWidth: data.length * 10 }}>
          {data.map((d, k) => <span key={d.day} className={k % (every * 2) === every ? 'alt' : undefined}>{k % every === 0 ? dayLabel(d.day) : ''}</span>)}
        </div>
      </div>
      {showTotal && <figcaption className="note">Total {rs(total)}</figcaption>}
    </figure>
  );
}

function niceTop(v) {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
