// Code 128 barcode encoder (no extra package needed).
// Works with every USB / Bluetooth / camera scanner that reads normal 1-D barcodes.

const P = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104, START_C = 105, CODE_B = 100, STOP = 106;

// Only plain keyboard characters (space to ~) can go in the barcode
export const validBarcode = (s) => /^[\x20-\x7E]+$/.test(s);

// Values of the symbols that make up the barcode (start, data, check digit, stop)
function symbols(text) {
  const out = [];
  if (/^\d{2,}$/.test(text)) {
    // Numbers only: pack two digits in each symbol (Code C), so the bars come out wider and easier to scan
    out.push(START_C);
    let i = 0;
    for (; i + 1 < text.length; i += 2) out.push(Number(text.slice(i, i + 2)));
    if (i < text.length) { out.push(CODE_B); out.push(text.charCodeAt(i) - 32); }
  } else {
    out.push(START_B);
    for (const ch of text) out.push(ch.charCodeAt(0) - 32);
  }
  let sum = out[0];
  for (let k = 1; k < out.length; k++) sum += out[k] * k;
  out.push(sum % 103, STOP);
  return out;
}

// Bars as [{ x, w }] in modules, plus the total width in modules
export function code128(text) {
  const bars = [];
  let x = 0;
  for (const v of symbols(text)) {
    const p = P[v];
    for (let k = 0; k < p.length; k++) {
      const w = Number(p[k]);
      if (k % 2 === 0) bars.push({ x, w });
      x += w;
    }
  }
  return { bars, width: x };
}

// Random barcode value: 13 digits, not starting with 0
export function randomBarcode(len = 13) {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  let s = String(1 + (a[0] % 9));
  for (let k = 1; k < len; k++) s += String(a[k] % 10);
  return s;
}
