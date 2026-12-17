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
  assert.match(await answer({},'How do I report an issue?'), /Help & feedback.+info@posnic.com/);
  assert.match(await answer({},'Why did my scheduled report stop?'),/15 minutes.+Resume.+operator review/);
  assert.match(await answer({},'How do I pause a scheduled report?'),/AI Assist . Schedules.+Pause.+History/);
  assert.equal(await answer({},'Run a scheduled report now'),null);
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

test('Cash Book guidance keeps recording separate from report requests and mutations', async () => {
  for (const question of ['What is the use of cash book?', 'Where is Cashbook?', 'How do I record an expense?', 'What does Cash Book do?']) {
    assert.match(await answer({},question),/^Open Cash Book.+Money Out.+Money In/);
  }
  for (const question of ['Record an expense', 'Show money out today', 'How much money in cash book?', 'What is my cash book balance?']) {
    assert.equal(await answer({},question),null);
  }
});
