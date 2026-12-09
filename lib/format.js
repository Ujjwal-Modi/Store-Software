export const CATEGORIES = ['Mechanical', 'Electrical', 'Stationery', 'Assets', 'General', 'Medical'];

export const UNITS = ['pcs', 'box', 'carton', 'packet', 'kg', 'bag', 'litre', 'roll', 'set'];

export const fmt = (n) => Number(n || 0).toLocaleString('en-IN');

export const when = (t) =>
  new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export function downloadCsv(filename, rows) {
  const text = rows
    .map((r) =>
      r
        .map((v) => {
          const s = String(v ?? '');
          return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        })
        .join(',')
    )
    .join('\n');
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
