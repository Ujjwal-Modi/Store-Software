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

export const PLANTS = ['Parle - Parle G', 'Teakay - Biscuit', 'C Box', 'Parle - Rusk', 'Teakay - cake', 'Colony'];

// Indian rupees, no paise unless there are some
export const rs = (n) =>
  '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

// Short rupees for chart labels: ₹12.5k, ₹3.2L, ₹1.1Cr
export function rsShort(n) {
  const v = Number(n || 0);
  const a = Math.abs(v);
  if (a >= 1e7) return '₹' + (v / 1e7).toFixed(a >= 1e8 ? 0 : 1) + 'Cr';
  if (a >= 1e5) return '₹' + (v / 1e5).toFixed(a >= 1e6 ? 0 : 1) + 'L';
  if (a >= 1e3) return '₹' + (v / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k';
  return '₹' + Math.round(v);
}

// YYYY-MM-DD in the computer's own time zone (India)
export function ymd(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

export function addDays(day, n) {
  const d = new Date(day + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return ymd(d);
}

export const dayLabel = (day) =>
  new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });

export const longDate = (t) =>
  new Date(t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

// IN / OUT / OPENING label for the log, history and CSVs
export const typeLabel = (m) => (m.is_opening ? 'OPENING' : m.type === 'in' ? 'IN' : 'OUT');
export const typePill = (m) => (m.is_opening ? 'popen' : m.type === 'in' ? 'pin' : 'pout');

