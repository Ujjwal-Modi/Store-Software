// PDF files made in the browser: Requirement file (indents) and Gate pass.
// jsPDF's built-in fonts have no ₹ sign, so amounts are written as "Rs.".

const COMPANY = 'Shree Tirupati Balajee Industries Pvt. Ltd.';
const RED = [191, 0, 6];
const INK = [48, 46, 46];
const MUTED = [111, 103, 103];

const num = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const stamp = (t = new Date()) =>
  new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

let logoCache;
async function logo() {
  if (logoCache !== undefined) return logoCache;
  try {
    const blob = await (await fetch('/teakay-logo.png')).blob();
    const url = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(blob); });
    const size = await new Promise((ok) => { const i = new Image(); i.onload = () => ok([i.naturalWidth, i.naturalHeight]); i.onerror = () => ok(null); i.src = url; });
    logoCache = size ? { url, w: size[0], h: size[1] } : null;
  } catch { logoCache = null; }
  return logoCache;
}

async function start(title, info) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const img = await logo();
  let x = 14;
  if (img) {
    const h = 14, w = (img.w / img.h) * h;
    doc.addImage(img.url, 'PNG', 14, 10, w, h);
    x = 14 + w + 5;
  }
  doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...INK).text(COMPANY, x, 16);
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...MUTED).text('Store department', x, 21);
  doc.setDrawColor(...RED).setLineWidth(0.8).line(14, 28, W - 14, 28);
  doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(...RED).text(title, W / 2, 37, { align: 'center' });

  // Two columns of "Label: value" lines under the title
  doc.setFontSize(10);
  let y = 45;
  for (let i = 0; i < info.length; i += 2) {
    [info[i], info[i + 1]].forEach((pair, col) => {
      if (!pair) return;
      const cx = col ? W / 2 + 4 : 14;
      doc.setFont('helvetica', 'bold').setTextColor(...INK).text(pair[0] + ':', cx, y);
      doc.setFont('helvetica', 'normal').text(String(pair[1] || '-'), cx + doc.getTextWidth(pair[0] + ':  '), y);
    });
    y += 6;
  }
  return { doc, autoTable, W, y: y + 1 };
}

function signatures(doc, W, y, labels) {
  const H = doc.internal.pageSize.getHeight();
  if (y > H - 40) { doc.addPage(); y = 30; }
  const top = Math.max(y + 24, H - 34);
  const gap = (W - 28) / labels.length;
  doc.setDrawColor(...MUTED).setLineWidth(0.3);
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...INK);
  labels.forEach((l, i) => {
    const x1 = 14 + i * gap + 4, x2 = 14 + (i + 1) * gap - 4;
    doc.line(x1, top, x2, top);
    doc.text(l, (x1 + x2) / 2, top + 5, { align: 'center' });
  });
}

function footer(doc, W) {
  const n = doc.getNumberOfPages();
  const H = doc.internal.pageSize.getHeight();
  for (let p = 1; p <= n; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...MUTED);
    doc.text(`Printed ${stamp()}  ·  Page ${p} of ${n}`, W - 14, H - 8, { align: 'right' });
  }
}

const tableStyle = {
  theme: 'grid',
  styles: { font: 'helvetica', fontSize: 9, cellPadding: 2, textColor: INK, lineColor: [220, 210, 210], lineWidth: 0.2 },
  headStyles: { fillColor: RED, textColor: 255, fontStyle: 'bold' },
  footStyles: { fillColor: [255, 245, 245], textColor: INK, fontStyle: 'bold' },
  margin: { left: 14, right: 14 },
};

// indents: rows from the indents table
export async function requirementPdf(indents, preparedBy) {
  const { doc, autoTable, W, y } = await start('PURCHASE REQUIREMENT', [
    ['Date', stamp()], ['Prepared by', preparedBy],
    ['Indents', indents.length + (indents.some((i) => i.critical) ? `  (${indents.filter((i) => i.critical).length} critical)` : '')], ['Indent nos.', indents.length > 3 ? `${indents[0].indent_no} … ${indents[indents.length - 1].indent_no}` : indents.map((i) => i.indent_no).join(', ')],
  ]);
  let total = 0;
  const body = indents.map((r, k) => {
    const q = Number(r.pending_qty);
    const amt = r.last_cost != null ? q * Number(r.last_cost) : null;
    if (amt) total += amt;
    const remarks = [Number(r.received_qty) > 0 ? `Asked ${num(r.qty)}, received ${num(r.received_qty)}` : '', !r.code ? 'New product' : '', r.note || '']
      .filter(Boolean).join('. ');
    return [k + 1, r.indent_no, r.critical ? `${r.product_name}\n[CRITICAL]` : r.product_name, r.code || '-', num(q), r.unit, r.last_cost != null ? money(r.last_cost) : '-', amt != null ? money(amt) : '-', remarks];
  });
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [['#', 'Indent no.', 'Product', 'Barcode', 'Qty', 'Unit', 'Last rate / unit (Rs.)', 'Est. amount (Rs.)', 'Remarks']],
    body,
    foot: [['', '', '', '', '', '', 'Total', money(total), '']],
    // Critical products: light red row, product name in bold red
    didParseCell: (d) => {
      if (d.section !== 'body' || !indents[d.row.index]?.critical) return;
      d.cell.styles.fillColor = [255, 236, 236];
      if (d.column.index === 2) { d.cell.styles.textColor = RED; d.cell.styles.fontStyle = 'bold'; }
    },
    columnStyles: {
      0: { cellWidth: 7 }, 1: { cellWidth: 20 }, 2: { cellWidth: 38 }, 3: { cellWidth: 20 },
      4: { halign: 'right', cellWidth: 13 }, 5: { cellWidth: 12 }, 6: { halign: 'right', cellWidth: 20 }, 7: { halign: 'right', cellWidth: 22 },
    },
  });
  doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...MUTED)
    .text('Est. amount = quantity x last purchase rate. New products have no last rate.' + (indents.some((i) => i.critical) ? '  Rows marked [CRITICAL] (shaded red) are critical products: buy these first.' : ''), 14, doc.lastAutoTable.finalY + 6, { maxWidth: W - 28 });
  signatures(doc, W, doc.lastAutoTable.finalY + 6, ['Prepared by (Store)', 'Checked by', 'Approved by']);
  footer(doc, W);
  doc.save(`Requirement-${new Date().toLocaleDateString('en-CA')}.pdf`);
}

// gp: gate_passes row; lines: [{ items:{name,unit}, code, qty, party, designation, plant, place, note }]
export async function gatePassPdf(gp, lines, preparedBy) {
  const plants = [...new Set(lines.map((l) => l.plant).filter(Boolean))].join(', ');
  const places = [...new Set(lines.map((l) => l.place).filter(Boolean))].join(', ');
  const { doc, autoTable, W, y } = await start('GATE PASS', [
    ['Gate pass no.', gp.gp_no], ['Date', stamp(gp.created_at)],
    ['Prepared by', preparedBy], ['Plant', plants],
    ['Place', places],
  ]);
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [['#', 'Item', 'Barcode', 'Qty', 'Unit', 'Issued to', 'Plant', 'Place', 'Remarks']],
    body: lines.map((l, k) => [
      k + 1, l.items?.name || l.code, l.code, num(l.qty), l.items?.unit || '',
      [l.party, l.designation].filter(Boolean).join(' / '), l.plant || '', l.place || '', l.note || '',
    ]),
    columnStyles: { 0: { cellWidth: 7 }, 1: { cellWidth: 38 }, 3: { halign: 'right', cellWidth: 13 }, 4: { cellWidth: 12 } },
  });
  let end = doc.lastAutoTable.finalY;
  if (gp.note) { doc.setFontSize(9).setTextColor(...INK).text('Note: ' + gp.note, 14, end + 6); end += 6; }
  signatures(doc, W, end, ['Store in-charge', 'Received by', 'Security']);
  footer(doc, W);
  doc.save(`GatePass-${gp.gp_no}.pdf`);
}
