'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
const pages = new Map();
const pageAccess = new Map();
for (const file of ['layouts/sidebar.html', 'layouts/header.html']) {
  const doc = JSDOM.fragment(read('frontend/' + file));
  for (const a of doc.querySelectorAll('a[href^="#/"]')) {
    const route = a.getAttribute('href').slice(2);
    const label = clean((a.querySelector('lang') || a).textContent);
    if (!label || !/^[\w/-]+$/.test(route)) continue;
    pages.set(route, label);
    const {module: area, access} = a.dataset;
    if (area && access) {
      if (!/^[a-z_]+$/i.test(area) || !/^(read|write|delete)(\|\|(read|write|delete))*$/.test(access))
        throw Error('Unsupported Assist menu permission for ' + route);
      pageAccess.set(route, [area, access]);
    }
  }
}
const palette = read('frontend/static/script/js/core/command-palette.js');
// The palette may require a more specific permission than menu visibility.
for (const m of palette.matchAll(/^\s*\['([^']+)', '([\w/-]+)', \['([^']+)', '([^']+)'\]/gm)) {
  pages.set(m[2], m[1]);
  pageAccess.set(m[2], [m[3], m[4]]);
}
const patterns = Array.from(read('frontend/static/script/js/routes.js').matchAll(/crossroads\.addRoute\('([^']+)'/g), m => m[1]);
const views = [];
for (const dir of ['frontend', 'frontend/layouts', 'frontend/modules', 'frontend/modals']) {
  for (const file of fs.readdirSync(path.join(root, dir)).sort().filter(f => f.endsWith('.html'))) {
    const html = read(dir + '/' + file);
    if (!/<(?:a|form|input|select|textarea)\b/i.test(html)) continue;
    const doc = JSDOM.fragment(html);
    for (const link of doc.querySelectorAll('a[href^="#/"]')) {
      const route = link.getAttribute('href').slice(2);
      const label = clean((link.querySelector('lang') || link).textContent);
      if (!pages.has(route) && /^[a-z][a-z0-9_/-]*$/i.test(route) && label && label.length <= 80) pages.set(route, label);
    }
    const labels = new Map(Array.from(doc.querySelectorAll('label[for]'), n => [n.htmlFor, clean(n.textContent).replace(/\s*\*$/, '')]));
    const records = new Map();
    for (const form of doc.querySelectorAll('form[id]')) records.set(form.id,new Map());
    for (const n of doc.querySelectorAll('input,select,textarea,.daterange-timepicker-all')) {
      const key = n.name || n.id;
      const type = n.matches('.daterange-timepicker-all') ? 'date range' : n.tagName === 'SELECT' ? 'choice' : n.type;
      if (!key || ['button','hidden','password','reset','submit'].includes(type) || /password|secret|token|api[_-]?key/i.test(key)) continue;
      const label = clean(labels.get(n.id) || n.getAttribute('aria-label') || n.getAttribute('data-placeholder') || n.placeholder || key.replace(/[_-]+/g,' '));
      const form = n.closest('form')?.id || '';
      if (label.length > 120) continue;
      const field = {key, label, type, ...(n.required && {required:true})};
      if (!records.has(form)) records.set(form,new Map());
      records.get(form).set(key,field);
    }
    for (const [form, fields] of records) views.push({source:dir.slice(9) + '/' + file, form, fields:[...fields.values()]});
  }
}
const operations = [];
for (const [route, methods] of Object.entries(JSON.parse(read('docs/openapi.json')).paths)) {
  for (const [method, spec] of Object.entries(methods)) if (spec.operationId) operations.push([method,route,spec.operationId]);
}
for (const entry of JSON.parse(read('api/src/services/assist-directory/workflows.json'))) {
  if (!pages.has(entry.page) || (entry.form && !views.some(v => v.form === entry.form)) ||
      (entry.view && !views.some(v => v.source === entry.view)) ||
      (entry.operation && !operations.some(op => op[2] === entry.operation))) {
    throw Error('Unresolved Assist workflow reference: ' + entry.page);
  }
}
const dest = path.join(root, 'api/src/services/assist-directory/inventory.json');
const collections = {pages:[...pages].sort(), pageAccess:[...pageAccess].sort(), patterns, views, operations};
const output = '{\n' + Object.entries(collections).map(([key, rows]) =>
  JSON.stringify(key) + ':[\n' + rows.map(row => JSON.stringify(row)).join(',\n') + '\n]').join(',\n') + '\n}\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(dest,'utf8').replace(/\r\n/g,'\n') !== output) throw Error('Run node scripts/build-assist-directory.cjs and commit the updated inventory.');
} else fs.writeFileSync(dest,output);
console.log(Object.fromEntries(Object.entries(collections).map(([k,v])=>[k,v.length])));
