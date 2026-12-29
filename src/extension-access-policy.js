'use strict';
const crypto = require('node:crypto');
// Host-owned labels: a package cannot relabel a refund grant as a read permission.
const permissions = Object.freeze({
  'state.read': 'Read this extension’s saved workspace',
  'state.write': 'Change this extension’s saved workspace',
  'products.read': 'Read product catalogue, prices and stock context',
  'products.metadata.write': 'Update reviewed product metadata',
  'listings.read': 'Read marketplace listings',
  'listings.publish': 'Publish or take marketplace listings offline',
  'stock.read': 'Read stock quantities and warehouse context',
  'stock.write': 'Reserve, debit or return stock through POSNIC',
  'stock.publish': 'Publish marketplace stock availability',
  'prices.read': 'Read selected price profiles',
  'prices.publish': 'Publish reviewed marketplace prices',
  'orders.read': 'Read external orders and their delivery details',
  'orders.import': 'Import external orders',
  'sales.import': 'Record completed external sales through the approved sales writer',
  'orders.acknowledge': 'Acknowledge external orders',
  'orders.pack': 'Save packing information',
  'orders.ship': 'Request shipment status changes',
  'orders.split': 'Split external orders',
  'orders.cancel': 'Cancel external orders',
  'customers.read': 'Read customer identity and contact details',
  'customers.import': 'Import customer details',
  'customers.write': 'Update or link customer records',
  'customers.export': 'Send customer details to declared external services',
  'reports.read': 'Read sales history and report data',
  'reports.export': 'Export report data',
  'payments.read': 'Read payment outcomes',
  'payments.collect': 'Initiate and record payments through POSNIC',
  'payments.refund': 'Issue refunds through POSNIC',
  'documents.read': 'Read and preview documents and receipts',
  'documents.print': 'Print using an approved device',
  'hardware.drawer': 'Open the cash drawer',
  'background.run': 'Run approved operations in the background',
});
function fail(code = 'extension_access_policy_invalid', status = 422) {
  throw Object.assign(new Error(code), { code, status });
}
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
function exact(value, keys) {
  if (!plain(value) || Object.keys(value).some(k => !keys.includes(k))) fail();
}
function text(value, max = 400) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) fail();
  return value.trim();
}
function normalize(policy, metadata) {
  if (policy === undefined) return null; // Existing packages retain their existing boundary.
  exact(policy, ['version', 'permissions', 'commands', 'connectorOperations', 'destinations']);
  if (policy.version !== 1 || !Array.isArray(policy.permissions) || !policy.permissions.length || policy.permissions.length > 40) fail();
  const rows = policy.permissions.map(row => {
    exact(row, ['id', 'required', 'purpose']);
    if (typeof row.id !== 'string' || !Object.hasOwn(permissions, row.id) || typeof row.required !== 'boolean') fail();
    return { id: row.id, required: row.required, purpose: text(row.purpose) };
  }).sort((a,b) => a.id.localeCompare(b.id));
  const ids = rows.map(r => r.id);
  if (new Set(ids).size !== ids.length) fail();
  const maps = {};
  for (const name of ['commands', 'connectorOperations']) {
    const map = policy[name] || {}, declared = metadata[name] || {};
    if (!plain(map) || Object.keys(map).length > 200 || Object.keys(map).some(k => !Object.hasOwn(declared,k)) || Object.keys(declared).some(k => !Object.hasOwn(map,k))) fail();
    maps[name] = Object.fromEntries(Object.keys(map).sort().map(k => {
      const list = map[k];
      if (!Array.isArray(list) || !list.length || list.length > 40 || new Set(list).size !== list.length || list.some(id => !ids.includes(id))) fail();
      return [k, [...list].sort()];
    }));
  }
  if (!Array.isArray(policy.destinations) || policy.destinations.length > 20) fail();
  const destinations = policy.destinations.map(d => {
    exact(d, ['origin', 'purpose']);
    let url; try { url = new URL(d.origin); } catch { fail(); }
    if (url.protocol !== 'https:' || url.origin !== d.origin || url.username || url.password) fail();
    return { origin: url.origin, purpose: text(d.purpose) };
  }).sort((a,b) => a.origin.localeCompare(b.origin));
  if (new Set(destinations.map(d=>d.origin)).size !== destinations.length) fail();
  return Object.freeze({ version: 1, permissions: rows, ...maps, destinations });
}
function digest(policy) { return crypto.createHash('sha256').update(JSON.stringify(policy)).digest('hex'); }
function selection(policy, selected) {
  if (!policy || !Array.isArray(selected) || selected.length > 40 || new Set(selected).size !== selected.length || selected.some(id => !policy.permissions.some(p => p.id === id))) fail('extension_access_selection_invalid');
  if (policy.permissions.some(p => p.required && !selected.includes(p.id))) fail('extension_required_access_missing');
  return [...selected].sort();
}
function review(policy) {
  return policy ? { version: 1, digest: digest(policy), permissions: policy.permissions.map(p => ({ ...p, label: permissions[p.id] })), destinations: policy.destinations } : null;
}
module.exports = { permissions, normalize, digest, selection, review, fail };
