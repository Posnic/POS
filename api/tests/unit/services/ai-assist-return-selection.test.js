'use strict';
// Parsing uses the quantity helpers only. Keep their checkout dependencies offline.
jest.mock('../../../src/controllers/dashboard.controller',()=>({}));
jest.mock('../../../src/services/ask-posnic-sale-draft.service',()=>({}));
jest.mock('../../../src/services/ask-posnic-catalog',()=>({}));
const {literalGoods,resolve} = require('../../../src/services/ai-assist-return-selection');
const lines=['Tea','Tea Gold','Soda','Chips'].map((item_name,i)=>({item_id:String(i+1),item_name,item_quantity:3}));
const codes=new Map([['1','T-001'],['2','T-002']]);
test.each(['and','plus','&','और','aur','மற்றும்'])('resolves both lines joined by %s or neither',join=>{
  const goods='two Tea '+join+' one Soda';
  expect(review('Refund '+goods,goods)).toEqual([{key:'1',quantity:2},{key:'3',quantity:1}]);
  expect(review('Refund '+goods,'one Soda')).toEqual([]);
  expect(review('Refund '+goods.replace('one','four'),goods.replace('one','four'))).toEqual([]);
});
test('counted compound receipt name takes priority over its components',()=>{
  const all=[...lines,{item_id:'5',item_name:'Tea & Soda',item_quantity:2}];
  expect(resolve('two Tea & Soda',all,codes,0).selection).toEqual([{key:'5',quantity:2}]);
});
test('remaining quantities use only the matched receipt lines',()=>{
  const cart=[...lines,{item_id:'5',item_name:'Tea & Soda',item_quantity:1.25}];
  expect(resolve('all remaining Tea & Soda',cart,codes,2)).toEqual({expected_return_count:2,selection:[{key:'5',quantity:1.25}]});
  expect(resolve('all the remaining SKU T-002 and two of the teas',cart,codes,1).selection)
    .toEqual([{key:'2',quantity:3},{key:'1',quantity:2}]);
  expect(resolve('the rest of the Soda',cart,codes,1).selection).toEqual([{key:'3',quantity:3}]);
  expect(review('refund all remaining Tea','Tea')).toEqual([]);
});
test.each(['all Tea and Soda','all remaining Tea and one Milk','all Tea plus one Tea','four of the teas','all remaining Tea except one'])('keeps ambiguous or invalid request manual for %s',goods=>{
  expect(resolve(goods,lines,codes,1).selection).toEqual([]);
});
function review(prompt,goods){
  return resolve(literalGoods(prompt,goods,lines,codes),lines,codes,0).selection;
}
test.each([
  ['Refund just Tea Gold on my latest bill','Tea'],
  ['Take back Tea Gold','Gold'],
  ['Return 0.25 Tea','25 Tea'],
  ['Refund two Tea','three Tea'],
  ['Take back two Tea and one Soda','two Tea'],
  ['Return one Tea, Chips','one Tea'],
  ['Refund three Soda and Tea','Tea'],
  ['Refund Tea unless opened','Tea'],
  ['Refund two Tea',''],
  ['Refund one Tea','Tea and one Soda'],
  ['Last sale was wrong. Refund part of it',undefined],
  ['Please refund five Soda','five Soda'],
  ['Please refund two Tea and two Tea','two Tea and two Tea'],
  ['पिछले बिल से दो Tea और एक Soda वापस करो','दो Tea'],
  ['Return two Tea but only if approved','two Tea'],
])('manual choice required for %s with model extraction %s',(question,goods)=>{
  expect(review(question,goods)).toEqual([]);
});
test.each([
  ['Refund two Tea on the last sale','Tea','1',2],
  ['Refund two Tea Gold','two Tea Gold','2',2],
  ['Refund 1.25 Tea from the last sale','1.25 Tea','1',1.25],
  ['पिछले बिल से २ Tea वापस करो','Tea','1',2],
  ['கடைசி பில்லில் இரண்டு Chips திரும்பப் பெற வேண்டும்','இரண்டு Chips','4',2],
  ['Refund one SKU T-002','one SKU T-002','2',1],
])('keeps submitted units in %s',(question,goods,key,quantity)=>{
  expect(review(question,goods)).toEqual([{key,quantity}]);
});

test.each(['Please prepare a refund for the last checkout in full',
  'The buyer wants money back for all items from the previous ticket.',
  'Process a reimbursement for the latest transaction in full'])('full scope comes from the operator: %s',question=>{
  const request=literalGoods(question,undefined,lines,codes);
  expect(resolve(request,lines,codes,1)).toEqual({expected_return_count:1,
    selection:lines.map(line=>({key:line.item_id,quantity:3}))});
  expect(resolve(request,[lines[0],lines[0]],codes,1).selection).toEqual([]);
});
test.each(['Refund the last checkout in full except Tea','Refund the last checkout',
  'Do not refund the previous ticket in full','Refund one item on the last bill in full',
  'Refund the last receipt in full if paid by card','Refund everything on the last bill except one Soda'])('never infer all lines from incomplete scope: %s',question=>{
  expect(resolve(literalGoods(question,'everything',lines,codes),lines,codes,0).selection).toEqual([]);
});
