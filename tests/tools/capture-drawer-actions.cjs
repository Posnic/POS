'use strict';
// Explicit opt-in: an existing file-backed Windows printer, never a real shop.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const create = require('../../src/cash-drawer-actions');
const raw = require('../../src/raw-print-service');
const { renderSale } = require('../../src/escpos-receipt');
const printer = process.env.POSNIC_CAPTURE_PRINTER;
const output = process.env.POSNIC_CAPTURE_FILE;
if (!printer || !output)
  throw new Error(
    'Set POSNIC_CAPTURE_PRINTER and POSNIC_CAPTURE_FILE to a diagnostic file-backed queue.',
  );
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-drawer-capture-'));
const results = [];
async function submit(label, bytes) {
  const before = fs.existsSync(output)
    ? fs.readFileSync(output)
    : Buffer.alloc(0);
  const input = path.join(dir, label + '.prn');
  fs.writeFileSync(input, bytes);
  const result = await raw.send({ printer, file: input, doc: label });
  assert(result.success, JSON.stringify(result));
  let captured;
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 50));
    if (!fs.existsSync(output)) continue;
    const all = fs.readFileSync(output);
    if (all.equals(bytes)) {
      captured = all;
      break;
    }
    if (
      all.length === before.length + bytes.length &&
      all.subarray(0, before.length).equals(before)
    ) {
      captured = all.subarray(before.length);
      break;
    }
  }
  assert(captured && captured.equals(bytes), 'spool bytes must match');
  fs.writeFileSync(path.join(dir, label + '.captured.prn'), captured);
  results.push({
    label,
    bytes: captured.length,
    pulses: [...captured.keys()].filter(
      (i) => captured[i] === 27 && captured[i + 1] === 112,
    ).length,
  });
  return { success: true };
}
(async () => {
  let auto = true,
    counter = 0;
  const manager = {
    loadCashDrawerConfig: () => ({
      method: 'printer',
      printerName: printer,
      pin: 0,
      autoOpenOnSale: auto,
    }),
    openCashDrawerViaPrinter: (name, pin) => {
      assert.equal(name, printer);
      return submit(
        'drawer-' + ++counter,
        Buffer.from([27, 112, pin, 25, 250]),
      );
    },
  };
  const actions = create(manager, path.join(dir, 'claims'));
  await actions.afterSale('no-print-sale');
  assert.equal(counter, 1);
  await actions.afterSale('no-print-sale');
  await create(manager, path.join(dir, 'claims')).afterSale('no-print-sale');
  assert.equal(counter, 1);
  await actions.afterSale('printed-sale');
  const receipt = renderSale(
    {
      storeName: 'DIAGNOSTIC',
      items: [{ name: 'Test', qty: 2, rate: 340, amount: 680 }],
      total: 680,
      currency: 'INR',
    },
    { paperWidth: '80', symbolGlyphs: false },
  );
  await submit('receipt-copy-1', receipt);
  await submit('receipt-copy-2', receipt);
  assert.equal(counter, 2);
  auto = false;
  await actions.afterSale('auto-disabled');
  assert.equal(counter, 2);
  await actions.manual();
  assert.equal(counter, 3);
  assert(
    results
      .filter((r) => r.label.startsWith('drawer'))
      .every((r) => r.pulses === 1),
  );
  assert(
    results
      .filter((r) => r.label.startsWith('receipt'))
      .every((r) => r.pulses === 0),
  );
  fs.writeFileSync(
    path.join(dir, 'results.json'),
    JSON.stringify(results, null, 2),
  );
  console.log(JSON.stringify({ dir, results }, null, 2));
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => raw.stop());
