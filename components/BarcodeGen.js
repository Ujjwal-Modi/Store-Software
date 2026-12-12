'use client';

import { useMemo, useState } from 'react';
import { code128, randomBarcode, validBarcode } from '@/lib/barcode';

// Label for a 3-inch (76 mm) thermal roll. Sizes in mm.
const PAGE_W = 76;
const PAGE_H = 32;
const BAR_W = 50;   // barcode width asked for: 5 cm
const BAR_H = 14;
const MAX_LEN = 24;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Barcode as an SVG drawn exactly 50 mm wide
function barsSvg(value) {
  const { bars, width } = code128(value);
  const rects = bars.map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="${BAR_H}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${BAR_W}mm" height="${BAR_H}mm" viewBox="0 0 ${width} ${BAR_H}" preserveAspectRatio="none" shape-rendering="crispEdges"><g fill="#000">${rects}</g></svg>`;
}

function labelHtml(value, name) {
  return `<div class="lbl">${barsSvg(value)}<div class="val">${esc(value)}</div>${name ? `<div class="nm">${esc(name)}</div>` : ''}</div>`;
}

function printLabels(value, name, copies) {
  const one = labelHtml(value, name);
  const doc = `<!doctype html><html><head><meta charset="utf-8"><title>Barcode ${esc(value)}</title><style>
    @page { size: ${PAGE_W}mm ${PAGE_H}mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: Arial, Helvetica, sans-serif; color: #000; }
    .lbl { width: ${PAGE_W}mm; height: ${PAGE_H}mm; padding-top: 2mm; display: flex; flex-direction: column; align-items: center; overflow: hidden; page-break-after: always; break-after: page; }
    .lbl:last-child { page-break-after: auto; break-after: auto; }
    .lbl svg { display: block; }
    .val { font: 600 10pt/1.2 "Courier New", monospace; letter-spacing: 1px; margin-top: 1mm; }
    .nm { font: 700 10pt/1.2 Arial, Helvetica, sans-serif; width: 70mm; text-align: center; margin-top: .8mm; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word; }
  </style></head><body>${Array.from({ length: copies }, () => one).join('')}</body></html>`;

  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const w = frame.contentWindow;
  w.document.open();
  w.document.write(doc);
  w.document.close();
  const go = () => {
    w.focus();
    w.print();
    setTimeout(() => frame.remove(), 1000);
  };
  setTimeout(go, 250);
}

// Label as a PNG at 300 dpi, same layout as the printed label
function downloadPng(value, name) {
  const DPI = 300;
  const px = (mm) => Math.round((mm / 25.4) * DPI);
  const W = px(PAGE_W), H = px(PAGE_H);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);

  const { bars, width } = code128(value);
  const bw = px(BAR_W), x0 = Math.round((W - bw) / 2), y0 = px(2), bh = px(BAR_H);
  const m = bw / width;
  g.fillStyle = '#000';
  for (const b of bars) {
    const a = Math.round(x0 + b.x * m), z = Math.round(x0 + (b.x + b.w) * m);
    g.fillRect(a, y0, z - a, bh);
  }

  g.textAlign = 'center'; g.textBaseline = 'top';
  let y = y0 + bh + px(1);
  g.font = `600 ${px(3.5)}px "Courier New", monospace`;
  g.fillText(value, W / 2, y);
  y += px(4.4);

  if (name) {
    g.font = `700 ${px(3.5)}px Arial, Helvetica, sans-serif`;
    const maxW = px(70);
    const lines = [];
    let line = '';
    for (const word of name.split(/\s+/)) {
      const t = line ? line + ' ' + word : word;
      if (g.measureText(t).width <= maxW || !line) line = t;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    if (lines.length > 2) { lines.length = 2; lines[1] = lines[1].replace(/.{0,2}$/, '…'); }
    for (const l of lines) { g.fillText(l, W / 2, y, maxW); y += px(4.2); }
  }

  const a = document.createElement('a');
  a.href = c.toDataURL('image/png');
  a.download = `barcode-${value.replace(/[^\w-]+/g, '_')}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export default function BarcodeGen({ stock = [], say }) {
  const [value, setValue] = useState('');
  const [name, setName] = useState('');
  const [copies, setCopies] = useState(1);

  const codes = useMemo(() => new Map(stock.map((i) => [i.code, i])), [stock]);
  const v = value.trim();
  const nm = name.trim();
  const ok = !!v && validBarcode(v) && v.length <= MAX_LEN;
  const existing = v ? codes.get(v) : null;
  const err = !v ? '' : !validBarcode(v) ? 'Use only letters, numbers and normal keyboard symbols.' : v.length > MAX_LEN ? `Keep it to ${MAX_LEN} characters or fewer so it fits in 5 cm.` : '';
  const nCopies = Math.min(100, Math.max(1, Number(copies) || 1));

  const generate = () => {
    let s = randomBarcode(13);
    for (let k = 0; k < 20 && codes.has(s); k++) s = randomBarcode(13);
    setValue(s);
  };

  const onValue = (e) => {
    const s = e.target.value;
    setValue(s);
    const hit = codes.get(s.trim());
    if (hit && !name.trim()) setName(hit.name);
  };

  return (
    <section className="band">
      <div className="wrap">
        <div className="head">
          <h2>Barcode generator</h2>
        </div>
        <div className="bcgen">
          <div className="slip bcslip">
            <div className="grid">
              <div className="f full">
                <label htmlFor="bc_val">Barcode value <i>*</i></label>
                <div className="bcrow">
                  <input id="bc_val" value={value} onChange={onValue} autoComplete="off" spellCheck={false} placeholder="Type a value or click Generate" maxLength={40} />
                  <button type="button" onClick={generate}>Generate</button>
                </div>
                {err ? <p className="note warn">{err}</p>
                  : existing ? <p className="note">Already used for <b>{existing.name}</b>. Printing it again is fine, for example to re-label the rack.</p>
                  : <p className="note">Generate makes a random 13-digit number that no product uses yet.</p>}
              </div>
              <div className="f full">
                <label htmlFor="bc_name">Product name</label>
                <input id="bc_name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Printed under the barcode" />
              </div>
              <div className="f">
                <label htmlFor="bc_copies">Copies</label>
                <input id="bc_copies" type="number" inputMode="numeric" min={1} max={100} value={copies} onChange={(e) => setCopies(e.target.value)} />
              </div>
            </div>
            <div className="acts">
              <button type="button" className="primary" disabled={!ok} onClick={() => printLabels(v, nm, nCopies)}>🖨 Print</button>
              <button type="button" disabled={!ok} onClick={() => { downloadPng(v, nm); say?.('Label downloaded'); }}>Download</button>
            </div>
            <p className="note" style={{ marginTop: 12 }}>
              In the print window choose your 3-inch label printer, set <b>Margins: None</b> and <b>Scale: 100%</b> (turn off “Fit to page”), so the barcode prints exactly 5 cm wide.
            </p>
          </div>

          <div className="bcprev">
            <div className="k">Preview (3-inch label, actual size on most screens)</div>
            <div className="bclabel">
              {ok ? (
                <>
                  <div dangerouslySetInnerHTML={{ __html: barsSvg(v) }} />
                  <div className="bcval">{v}</div>
                  {nm && <div className="bcname">{nm}</div>}
                </>
              ) : <div className="bcempty">Enter a barcode value</div>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
