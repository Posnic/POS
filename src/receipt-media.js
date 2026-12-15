'use strict';

// Physical media is local to a queue. pageSize on a sales target still names
// the existing design template so changing printers never rewrites the design.
function validateOutput(value, method) {
  if (!value || !['driver','pdf','save-pdf'].includes(method) ||
      !['default','mono','colour'].includes(value.colour) ||
      !Number.isInteger(value.scale) || value.scale < 50 || value.scale > 100 ||
      typeof value.background !== 'boolean' || typeof value.ask !== 'boolean' ||
      (value.ask && method !== 'driver')) throw Error('Check receipt colour, scale and print dialogue settings.');
  const { colour, scale, background, ask } = value;
  return { colour, scale, background, ask };
}

// Apply scaling before measuring the roll. The driver must not scale again.
function applyOutput(doc, output) {
  const node = doc.querySelector('.rd-document') || doc.body;
  // Filtering the entire receipt makes Chromium rasterise every line of
  // text. Keep vector text and convert the ink colours separately.
  if (output.colour === 'mono') {
    const changes=[];
    for (const element of [node,...node.querySelectorAll('*')]) {
      if (element.matches('img,canvas,svg')) {
        changes.push([element,'filter','grayscale(1)']);
        continue;
      }
      const style=doc.defaultView.getComputedStyle(element);
      for (const name of ['color','background-color','border-top-color','border-bottom-color','border-left-color','border-right-color']) {
        const parts=style.getPropertyValue(name).match(/^rgba?\(([^)]+)\)$/);
        if (!parts) continue;
        const [r,g,b,a=1]=parts[1].split(',').map(Number);
        if (!a || (r===g && g===b)) continue;
        const grey=Math.round(0.299*r+0.587*g+0.114*b);
        changes.push([element,name,'rgba('+[grey,grey,grey,a].join(',')+')']);
      }
    }
    for (const [element,key,value] of changes) element.style.setProperty(key,value,'important');
  }
  if (output.scale !== 100) node.style.setProperty('zoom',String(output.scale / 100),'important');
  if (!output.background) {
    const style=doc.createElement('style');
    style.textContent='html,body,body *{background-image:none!important;background-color:transparent!important}';
    doc.head.appendChild(style);
  }
}

function validate(input, method) {
  if (!input || typeof input !== 'object' || !['driver','pdf','save-pdf'].includes(method)) {
    throw new Error('Custom receipt media requires a printer driver or PDF.');
  }
  const { source, width, printable, height, left, right, top, bottom, landscape } = input;
  if (!['roll','sheet','system'].includes(source) || typeof landscape !== 'boolean' ||
      ![width, printable, height, left, right, top, bottom].every(v => Number.isFinite(v) && v >= 0) ||
      width < 15 || width > 300 || printable < 15 || printable > width ||
      (source === 'sheet' ? height < 15 || height > 1000 : height !== 0) ||
      (source !== 'sheet' && landscape) || (source === 'system' && method !== 'driver') ||
      (landscape ? height : printable) - left - right < 15 ||
      (source === 'sheet' && (landscape ? printable : height) - top - bottom < 15) ||
      top + bottom > 250) {
    throw new Error('Check printable width, margins, page length and orientation.');
  }
  return { source, width, printable, height, left, right, top, bottom, landscape };
}

// Serialized into an isolated print window. Use final logical dimensions
// throughout, so neither Electron nor a subsequent PDF viewer rotates twice.
function fitReceiptMedia(doc, media) {
  const { source, printable, height, left, right, top, bottom, landscape } = media;
  const sheet = source === 'sheet';
  const edge = sheet ? (media.width - printable) / 2 : 0;
  const pageWidth = landscape ? height : sheet ? media.width : printable;
  const pageHeight = landscape ? media.width : height;
  const inner = (landscape ? height : printable) - left - right;
  const margins = landscape ? [top + edge,right,bottom + edge,left] : [top,right + edge,bottom,left + edge];
  const content = doc.querySelector('.rd-document') || doc.body;
  const style = doc.createElement('style');
  style.textContent = 'html,body{margin:0!important;padding:0!important;height:auto!important;min-height:0!important;' +
    'width:' + inner + 'mm!important;max-width:none!important;overflow:visible!important;}' +
    'body{display:flow-root!important}.rd-document{box-sizing:border-box!important;display:flow-root!important;' +
    'margin:0!important;width:100%!important;max-width:100%!important;min-height:0!important;height:auto!important}' +
    'img,canvas{max-width:100%;height:auto}';
  doc.body.appendChild(style);
  const rect = content.getBoundingClientRect();
  if (!rect.height || !rect.width) throw new Error('Receipt has no measurable content.');
  if (content.scrollWidth > content.clientWidth + 1) throw new Error('Receipt overflows the printable width. Choose a narrower design.');
  const mm = pageHeight || Math.max(20, Math.ceil(((rect.height + 2) * 25.4 / 96 + top + bottom) * 10) / 10);
  if (source === 'roll' && mm > 3000) throw new Error('Receipt exceeds the roll segment limit. Choose fixed sheets or save a paginated PDF.');
  const size = source === 'system' ? 'auto' : pageWidth + 'mm ' + mm + 'mm';
  style.textContent += '@page{size:' + size + ';margin:' + margins.join('mm ') + 'mm;}';
  return { width: Math.round(pageWidth * 1000), height: Math.round(mm * 1000) };
}

function driverOptions(target, printerName) {
  const method = target.printMode || (/\bTSP[ -]?(100|143)(?!\d)/i.test(printerName) ? 'driver' : null);
  if (!['driver','pdf','save-pdf'].includes(method)) return null;
  return { printerName, outputMethod: method, receiptLayout: target.receiptLayout,
    receiptOutput: target.receiptOutput,
    pageSize: target.pageSize || '80mm', fitReceipt: /mm$/.test(target.pageSize || '80mm'), copies: target.copies || 1,
    silent: true, strictPrinter: true, forceHtml: true, salesReceipt: true };
}

// A legacy sale has no designer HTML. Reuse the internationalized sale
// layout, including its already-escaped values and the original picture bits.
function saleDocument(sale, paperWidth) {
  const plan = require('./escpos-unicode').layout(sale, { paperWidth, openDrawer: false, compactItems: true });
  const body = plan.body.replace(/<canvas data-picture="(\d+)"[^>]*><\/canvas>/g, (_, index) => {
    const { width, height, data } = plan.pictures[Number(index)];
    const bits = Buffer.from(data, 'base64');
    const pixels = Buffer.alloc(width * height * 4, 255);
    for (let i = 0; i < width * height; i++) {
      if (bits[i >> 3] & (128 >> (i & 7))) pixels.fill(0, i * 4, i * 4 + 3);
    }
    const image = require('electron').nativeImage.createFromBitmap(pixels, { width, height });
    return '<img alt="" style="display:block;margin:auto;max-width:100%;width:' +
      width / 8 + 'mm" src="' + image.toDataURL() + '">';
  });
  const wide = String(paperWidth) !== '58';
  return '<!doctype html><meta charset="utf-8"><style>body{margin:0;font:12px/1.35 sans-serif}' +
    (wide ? '.rd-document{font:600 15px/1.45 Arial,sans-serif}.rd-document table{font-size:14px;border-collapse:collapse}' +
      'th,td{vertical-align:top;padding:5px 0}th{border-bottom:1px solid}td.name{padding-right:4px}' : '') +
    '.rd-document{overflow-wrap:anywhere}.line,.pair>div{white-space:pre-wrap}' +
    '.pair{display:grid;grid-template-columns:1fr 1fr;gap:4px}.pair>div{min-width:0}' +
    '.pair>div:last-child,th,td{text-align:right}table{width:100%;table-layout:fixed;font:inherit}' +
    '.name{text-align:left}tr{break-inside:avoid}</style><article class="rd-document" data-receipt-design="' +
    paperWidth + '">' + body.replace(/font-size:(\d+)px/g, (_, size) => 'font-size:' + Number(size)/2 + 'px') + '</article>';
}

function shortRollForm(form, page) {
  return Number.isFinite(form?.paperHeightMm) && form.paperHeightMm > 0 &&
    form.paperHeightMm * 1000 < page.height;
}

module.exports = { shortRollForm, validateOutput, applyOutput, validate, fitReceiptMedia, driverOptions, saleDocument };
