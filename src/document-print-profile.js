'use strict';

// Device routing only: never replicate printer names or print jobs between tills.
const papers = Object.freeze({ a4: [210000, 297000], a5: [148000, 210000],
  letter: [215900, 279400], '100x150': [100000, 150000], '102x152': [102000, 152000],
  '80mm-512': [64000, 1000000], '80mm': [80000, 1000000], '58mm': [58000, 1000000] });
function normalize(value = {}) {
  return { printerName: '', paperSize: 'a4', copies: 1, method: 'html',
    landscape: false, scaling: 'shrink', ...value };
}
function validate(value, {purchase=false}={}) {
  const v = normalize(value);
  if (typeof v.printerName !== 'string' || v.printerName.length > 256 || /[\r\n\0]/.test(v.printerName) ||
      (!papers[v.paperSize] && v.paperSize !== 'custom' && !(purchase && v.paperSize==='112mm')) || !Number.isInteger(v.copies) || v.copies < 1 || v.copies > 20 ||
      !['html', 'pdf', 'save-pdf', 'exact'].includes(v.method) || typeof v.landscape !== 'boolean' ||
      !['shrink', 'actual'].includes(v.scaling) ||
      (v.method === 'exact' && !['58mm', '80mm', '80mm-512'].includes(v.paperSize))) {
    throw new Error('Choose valid printer, method, paper and copies. Exact thermal layout requires a receipt roll.');
  }
  if (v.paperSize === 'custom' && (!Number.isFinite(v.widthMm) || !Number.isFinite(v.heightMm) || v.widthMm < 15 || v.widthMm > 300 || v.heightMm < 15 || v.heightMm > 1000)) throw new Error('Custom paper must be 15–300 mm wide and 15–1000 mm high.');
  return Object.fromEntries(['printerName','paperSize','copies','method','landscape','scaling', ...(v.paperSize === 'custom' ? ['widthMm','heightMm'] : [])].map(k => [k, v[k]]));
}
function profiles(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 100) throw new Error('Invalid document profiles.');
  const out = {};
  for (const [id, value] of Object.entries(input)) {
    if (id === 'purchase') {
      const v = validate(value, {purchase:true});
      if (!['58mm','80mm','112mm','a4'].includes(v.paperSize) || v.method !== 'html' || !v.printerName ||
          v.landscape || ['barcode','supplierReference'].some(k => typeof value[k] !== 'boolean')) {
        throw new Error('Choose a purchase printer, paper and content.');
      }
      out.purchase = {...v, barcode:value.barcode, supplierReference:value.supplierReference};
      continue;
    }
    if (!/^(report|product-label|[a-z0-9][a-z0-9.-]{1,100}:[a-z0-9][a-z0-9-]{0,60})$/.test(id)) throw new Error('Invalid document profile identifier.');
    if (id === 'report' && (!['a4','a5','letter'].includes(value.paperSize) || !['pdf','save-pdf'].includes(value.method))) throw new Error('Reports use PDF output on sheet paper.');
    if (id === 'product-label' && (!['custom','a4'].includes(value.paperSize) || !['html','pdf','save-pdf'].includes(value.method))) throw new Error('Choose custom label media or an A4 label sheet.');
    out[id] = validate(value);
  }
  return out;
}
function options(value) {
  const v = validate(value), size = v.paperSize === 'custom' ? [Math.round(v.widthMm*1000),Math.round(v.heightMm*1000)] : papers[v.paperSize];
  const narrow = v.paperSize === '80mm-512';
  return { printerName: v.printerName, copies: v.copies, landscape: v.landscape,
    pageSize: narrow ? '80mm' : /mm$/.test(v.paperSize) ? v.paperSize : { width: size[0], height: size[1] },
    thermalRaster: v.method === 'exact', fitReceipt: narrow || /mm$/.test(v.paperSize),
    ...(narrow ? { rollDots: 512 } : {}),
    fitLabelWidth: v.scaling === 'shrink', exactPageSize: true, strictPrinter: true,
    outputMethod: v.method, silent: true, printBackground: true };
}
module.exports = { papers, normalize, validate, profiles, options };
