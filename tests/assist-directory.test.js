'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {answer} = require('../api/src/services/assist-directory');

test('checked-in directory matches the current POS sources and workflow references', () => {
  execFileSync(process.execPath,[path.resolve(__dirname,'../scripts/build-assist-directory.cjs'),'--check']);
});
test('answers distinguish customer structure, sales filters, routes and live actions', async () => {
  assert.match(await answer({},'What is the data structure of the customer form?'), /Name \[name\] \(text, required/);
  assert.match(await answer({},'How can I filter the sales report?'), /Payment method/);
  assert.match(await answer({},'List available reports'), /Sales Report \(#\/salereport/);
  assert.match(await answer({},'How do I report an issue?'), /Contact support.+info@posnic.com/);
  assert.equal(await answer({},'Create a customer named Kay'),null);
  assert.equal(await answer({},'Show sales yesterday'),null);
});
test('extension help uses the current request and excludes disabled packages',async () => {
  const req = {};
  const response = await answer(req,'Which extension pages are available?', async current => {
    assert.equal(current,req);
    return {extensions:[{displayName:'Kitchen',enabled:true,installed:true,searchPages:[{label:'Kitchen summary'}]}, {displayName:'Hidden',enabled:false,installed:true}]};
  });
  assert.match(response,/Kitchen summary/);
  assert.doesNotMatch(response,/Hidden/);
});
