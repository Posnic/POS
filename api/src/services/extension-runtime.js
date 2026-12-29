'use strict';
// Process-local registry is populated only by the verified package loader at
// API startup. HTTP requests cannot register code or choose module paths.
const installed = new Map();
// Only a local desktop supervisor can observe this database's processes.
let desktopObservers = new WeakMap();
function bindDesktopObserver(db, observe) {
  desktopObservers.set(db, observe);
}
function desktopObserver(db) {
  return desktopObservers.get(db);
}
const capabilities = Object.freeze([
  'desktop.connectors.v1',
  'namespace.commands.v1',
  'access.consent.v1',
  'namespace.clock.v1',
  'ui.contributions.v1',
  'ui.entity-contributions.v1',
  'connector.requests.v1',
  'connector.context.v1',
  'sales.external-posting.v1',
  'documents.preview.v1',
  'sales.workspace-contributions.v1',
  'stock.durable-debit.v1',
  'stock.lifecycle.v1',
  'sales.adjusted-quantity.v1',
  'payments.verified-result.v1',
  'payments.split-recording.v1',
  'sales.counter-price-entry.v1',
  'receipts.normal-template.v1',
  'receipts.unpaid-basket.v1',
  'catalog.command-selection.v1',
  'sales.paged-history.v1',
  'sales.date-range-report.v1',
  'reports.text-export.v1',
]);
function get(extensionId) {
  return installed.get(extensionId) || null;
}
function registerVerified(descriptor, packageDigest) {
  if (
    !descriptor ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(descriptor.id || '') ||
    typeof descriptor.plan !== 'function' ||
    !/^[a-f0-9]{64}$/.test(packageDigest || '')
  )
    throw new Error('Invalid verified extension descriptor');
  installed.set(descriptor.id, Object.freeze({ ...descriptor, packageDigest }));
}
function list() {
  return [...installed.values()];
}
function clear() {
  installed.clear();
  desktopObservers = new WeakMap();
}
module.exports = { get, list, registerVerified, capabilities, clear, bindDesktopObserver, desktopObserver };
