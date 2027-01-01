'use strict';
// Build an opt-in pilot from the reviewed demo worker. Only the six files
// enumerated below can enter the signed ZIP. All supervisor code stays out.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { AssetUpdater } = require('../../src/asset-updater');
const { sandboxManifest } = require('./accounting-practice-connector.cjs');

// Reuse the practice preview and approval rules, removing the simulator entirely.
function sandboxWorker(source) {
  const signature = 'function plan({ state, command: c })';
  const start = source.indexOf("  check(c.type === 'flush'");
  const end = source.indexOf("\n}\nlet input = '';", start);
  if (!source.includes(signature) || start < 0 || end <= start) throw Error('Review sandbox worker');
  return source.slice(0, start).replace(signature, 'function plan({ state, command: c, context })') +
    `  const proof = context?.sandboxReceipt;
  check(c.type === 'acknowledge' && prior.status === 'queued' &&
    lookup(state, prior) === 'missing' && proof?.jobId === jobId &&
    typeof proof.receiptId === 'string' && proof.receiptId.length > 0);
  state.receipts.push({ jobId, document: prior.document, receiptId: proof.receiptId });
  prior.status = 'posted';
  return done({ jobId, posted: true });` + source.slice(end);
}

function files() {
  const read = name => fs.readFileSync(path.join(__dirname, 'accounting-fixture', name), 'utf8');
  const metadata = sandboxManifest(JSON.parse(read('extension.json')));
  const html = read('index.html')
    .replace('QUICKBOOKS ONLINE · PRACTICE', 'QUICKBOOKS ONLINE · SANDBOX')
    .replace('Synthetic data only. No connection to Intuit or your shop’s sales.',
      'Test data only. Export sends approved receipts to your connected Intuit sandbox company.');
  const script = "'use strict';\nconst practiceConnectorEnabled = true;\n" + read('review.js')
    .replaceAll("'practice.export'", "'sandbox.export'")
    .replaceAll("'practice.reconcile'", "'sandbox.reconcile'")
    .replace('Posted to the practice company through the local connector.',
      'Receipt verified in the connected Intuit sandbox company.')
    .replace("row.jobId + ' · ' + row.status",
      "row.jobId + ' · ' + (row.status === 'orphan' ? 'Missing from the shared journal' : row.status)")
    .replace("message = issues.length", `message = report.some(row => row.status === 'orphan')
        ? 'Pause exports for this company on every till. Do not resend the receipt. Check the journal backup and reconcile each till before resuming. ' + issues.join(', ')
        : issues.length`)
    .replace('Export through connector', 'Export to QuickBooks sandbox')
    .replace('Connect demo company', 'Use sandbox mapping')
    .replace("'Disconnect'", "'Disconnect this till'")
    .replace('Disconnected. The queue is preserved.',
      'This till is disconnected. The queue is preserved. Intuit authorization is unchanged.')
    .replace('Practice company connected.', 'Sandbox mapping selected.')
    .replace('Connect demo-company using demo-item and demo-account.',
      'Use demo-item and demo-account with the sandbox company authorized by your administrator.')
    .replaceAll('practice company', 'sandbox company')
    .replaceAll('practice receipt', 'sandbox receipt');
  if (!html.includes('Export sends approved receipts') || html.includes('No connection to Intuit') ||
      !script.includes("'sandbox.export'") || !script.includes("'sandbox.reconcile'") ||
      !script.includes('Pause exports') || !script.includes('Missing from the shared journal') ||
      !script.includes('Export to QuickBooks sandbox') || script.includes("'practice."))
    throw Error('Review the sandbox page and permission labels before packaging');
  return new Map([
    ['extension.json', JSON.stringify(metadata)],
    ['state.json', read('state.json')],
    ['worker.cjs', sandboxWorker(read('worker.cjs').replace(/\r\n/g, '\n'))],
    ['index.html', html],
    ['review.js', script],
    ['review.css', read('review.css') + '\n#message { overflow-wrap: anywhere; }\n'],
  ]);
}

async function buildSandboxArchive(privateKey) {
  const source = files();
  const { id, version } = JSON.parse(source.get('extension.json'));
  const manifest = { kind: 'extension:' + id, version, files: [] };
  const zip = require('archiver')('zip');
  const chunks = [];
  zip.on('data', chunk => chunks.push(chunk));
  const done = once(zip, 'end');
  for (const [name, text] of source) {
    const bytes = Buffer.from(text);
    manifest.files.push({ path: name, sha256: AssetUpdater.hash(bytes) });
    zip.append(bytes, { name, date: new Date('2000-01-01T00:00:00Z') });
  }
  manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey)
    .toString('base64');
  zip.append(JSON.stringify(manifest), { name: 'manifest.json', date: new Date('2000-01-01T00:00:00Z') });
  await zip.finalize();
  await done;
  return Buffer.concat(chunks);
}
module.exports = { buildSandboxArchive };
