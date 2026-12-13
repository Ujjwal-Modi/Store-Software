// Gate pass slip for a 3-inch (76 mm) thermal roll printer.
// Printed from a hidden iframe. The page height is measured after layout,
// so the printer feeds only as much paper as the gate pass needs.
import { code128 } from '@/lib/barcode';

const PAGE_W = 76;      // paper width, mm
const PAD = 3;          // side margin inside the paper, mm
const COMPANY = 'Shree Tirupati Balajee Industries Pvt. Ltd.';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const stamp = (t = new Date()) =>
  new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const uniq = (a) => [...new Set(a.filter(Boolean))].join(', ');

// Gate pass number as a scannable Code 128 barcode, 46 mm wide
function gpBarcode(value) {
  try {
    const { bars, width } = code128(value);
    const rects = bars.map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="10"/>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="46mm" height="9mm" viewBox="0 0 ${width} 10" preserveAspectRatio="none" shape-rendering="crispEdges"><g fill="#000">${rects}</g></svg>`;
  } catch { return ''; }
}

// gp: gate_passes row; lines: [{ items:{name,unit}, code, qty, party, designation, plant, place, note }]
export function printGatePassSlip(gp, lines, preparedBy) {
  const people = uniq(lines.map((l) => [l.party, l.designation].filter(Boolean).join(' / ')));
  const rows = lines.map((l, k) => `
    <tr class="it"><td class="n">${k + 1}.</td><td class="nm">${esc(l.items?.name || l.code)}</td><td class="q">${num(l.qty)} ${esc(l.items?.unit || '')}</td></tr>
    <tr class="sub"><td></td><td colspan="2">${esc(l.code)}${l.note ? ' · ' + esc(l.note) : ''}</td></tr>`).join('');
  const units = uniq(lines.map((l) => l.items?.unit));
  const sameUnit = units && !units.includes(',');
  const totalQty = lines.reduce((s, l) => s + Number(l.qty || 0), 0);

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Gate pass ${esc(gp.gp_no)}</title><style id="pg">
    @page { size: ${PAGE_W}mm 200mm; margin: 0; }
  </style><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #fff; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font: 9pt/1.25 Arial, Helvetica, sans-serif; color: #000; }
    .slip { width: ${PAGE_W}mm; padding: 3mm ${PAD}mm 4mm; }
    table { font: inherit; color: inherit; }
    .c { text-align: center; }
    .logo { height: 9mm; display: block; margin: 0 auto 1mm; filter: grayscale(1) contrast(1.4); }
    .co { font-weight: 700; font-size: 9pt; }
    .dept { font-size: 8pt; }
    .title { font-weight: 800; font-size: 13pt; letter-spacing: 2px; margin: 1.5mm 0 .5mm; border-top: 1.2px solid #000; border-bottom: 1.2px solid #000; padding: .8mm 0; }
    .gpno { font: 700 12pt/1.2 "Courier New", monospace; margin-top: 1mm; }
    .bc svg { display: block; margin: 1mm auto 0; }
    .info { width: 100%; border-collapse: collapse; margin-top: 2mm; }
    .info td { vertical-align: top; padding: .3mm 0; }
    .info td:first-child { font-weight: 700; white-space: nowrap; padding-right: 1.5mm; width: 1%; }
    .hr { border-top: 1px dashed #000; margin: 2mm 0 1mm; }
    .items { width: 100%; border-collapse: collapse; }
    .items th { text-align: left; font-size: 8pt; border-bottom: 1px solid #000; padding-bottom: .5mm; }
    .items th.q, .items td.q { text-align: right; white-space: nowrap; padding-left: 1.5mm; }
    .items td { vertical-align: top; }
    .items td.n { width: 5mm; }
    .it td { padding-top: 1mm; font-weight: 700; }
    .it td.nm { word-break: break-word; }
    .sub td { font: 7.5pt/1.2 "Courier New", monospace; padding-bottom: .5mm; word-break: break-all; }
    .tot { display: flex; justify-content: space-between; font-weight: 700; border-top: 1px solid #000; margin-top: 1mm; padding-top: 1mm; }
    .note { margin-top: 1.5mm; font-size: 8.5pt; word-break: break-word; }
    .sign { display: flex; gap: 3mm; margin-top: 12mm; }
    .sign div { flex: 1; border-top: 1px solid #000; padding-top: .8mm; text-align: center; font-size: 7.5pt; }
    .foot { margin-top: 3mm; text-align: center; font-size: 7pt; }
  </style></head><body><div class="slip" id="slip">
    <div class="c">
      <img class="logo" src="${location.origin}/teakay-logo.png" alt="" onerror="this.remove()">
      <div class="co">${esc(COMPANY)}</div>
      <div class="dept">Store department</div>
      <div class="title">GATE PASS</div>
      <div class="gpno">${esc(gp.gp_no)}</div>
      <div class="bc">${gpBarcode(gp.gp_no)}</div>
    </div>
    <table class="info">
      <tr><td>Date</td><td>${esc(stamp(gp.created_at))}</td></tr>
      <tr><td>Issued to</td><td>${esc(people || '-')}</td></tr>
      <tr><td>Plant</td><td>${esc(uniq(lines.map((l) => l.plant)) || '-')}</td></tr>
      <tr><td>Place</td><td>${esc(uniq(lines.map((l) => l.place)) || '-')}</td></tr>
      <tr><td>Prepared by</td><td>${esc(preparedBy || '-')}</td></tr>
    </table>
    <div class="hr"></div>
    <table class="items">
      <thead><tr><th colspan="2">Item / barcode</th><th class="q">Qty</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="tot"><span>${lines.length} item${lines.length === 1 ? '' : 's'}</span><span>${sameUnit ? 'Total ' + num(totalQty) + ' ' + esc(units) : ''}</span></div>
    ${gp.note ? `<div class="note"><b>Note:</b> ${esc(gp.note)}</div>` : ''}
    <div class="sign"><div>Store in-charge</div><div>Received by</div><div>Security</div></div>
    <div class="foot">Printed ${esc(stamp())}</div>
  </div></body></html>`;

  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    // Laid out at the real paper width so the measured height is right
    frame.style.cssText = `position:fixed;left:-9999px;top:0;width:${PAGE_W}mm;height:10px;border:0;visibility:hidden;`;
    document.body.appendChild(frame);
    const w = frame.contentWindow;
    w.document.open();
    w.document.write(html);
    w.document.close();

    const go = () => {
      const slip = w.document.getElementById('slip');
      const mm = Math.ceil((slip.getBoundingClientRect().height * 25.4) / 96) + 4;
      w.document.getElementById('pg').textContent = `@page { size: ${PAGE_W}mm ${Math.max(mm, 60)}mm; margin: 0; }`;
      w.focus();
      w.print();
      setTimeout(() => { frame.remove(); resolve(); }, 1000);
    };
    // Wait for the logo (or give up after 1.5 s) before measuring
    const img = w.document.querySelector('.logo');
    if (img && !img.complete) {
      const t = setTimeout(go, 1500);
      img.onload = img.onerror = () => { clearTimeout(t); setTimeout(go, 50); };
    } else setTimeout(go, 150);
  });
}
