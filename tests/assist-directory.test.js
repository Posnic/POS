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
  for (const question of ['What is the use of cash book?', 'Where is Cashbook?', 'What does Cash Book do?']) {
    assert.match(await answer({},question),/^Open Cash Book.+Money Out.+Money In/);
  }
  for (const question of ['How do I record an expense?', 'How can we log an electricity expense?']) {
    assert.equal(await answer({},question),'Open Cash Book and choose Money Out.\nCheck the amount and category before saving.');
  }
  for (const question of ['Record an expense', 'Show money out today', 'How much money in cash book?', 'What is my cash book balance?']) {
    assert.equal(await answer({},question),null);
  }
});

test('menu directions preserve whole labels across shop qualifiers without reading business data',()=>{
  const {pageDirections}=require('../api/src/services/assist-directory');
  const {pages}=require('../api/src/services/assist-directory/inventory.json');
  for(const [,label] of pages){
    const plain=pageDirections('Where is the '+label+'?');
    assert.ok(plain && plain.length<180,label);
    for(const scope of ['in my shop','in our outlet','in my store','in the POS','in my branch']){
      const question='How do I get to the '+label+' screen '+scope+'?';
      assert.equal(pageDirections(question),plain,question);
    }
  }
  for(const question of ['Where are customers in Pune?','Where are invoices for July in my shop?',
    'How to find low stock for Coke in my shop?', 'Show items in my store','Where is my receipt from Tuesday?',
    'How do I check the stock for milk in our outlet?', 'Where are sales in my second branch?'])
    assert.equal(pageDirections(question),null,question);
});
