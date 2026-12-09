'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {app} = require('electron');
const BillManager = require('../../src/bill-manager');
const {layout} = require('../../src/escpos-unicode');

const profile = process.env.ASSIST_TEST_PROFILE;
app.setPath('userData', profile);
app.on('window-all-closed', () => {});

async function check() {
  await app.whenReady();
  const {payload, receipt} = JSON.parse(fs.readFileSync(path.join(profile, 'job.json'), 'utf8'));
  const document = layout(payload).body;
  for (const detail of ['RECEIPT', receipt, 'Cola', '130.00', 'Cash']) {
    assert.ok(document.includes(detail), 'Missing on receipt: ' + detail);
  }
  const jobs = [];
  const printer = new BillManager({
    getDefaultPrinter: async () => ({name:'Test counter'}),
    sendRawToPrinter: async (name, bytes, label) => {
      jobs.push({name, bytes:Buffer.from(bytes), label});
      return {success:true};
    }
  });
  assert.deepEqual(await printer._printOne(payload), {ok:true, error:''});
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].label, 'Posnic Receipt');
  assert.ok(jobs[0].bytes.includes(Buffer.from([0x1d,0x76,0x30])), 'Missing ESC/POS raster data');
}

check().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
