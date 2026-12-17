'use strict';
const {range,answer}=require('../../src/services/ai-assist-sales-forecast.js');
const {test}=require('node:test'), assert=require('node:assert/strict');
const boundary=range('UTC',new Date('2025-01-31T12:00:00Z'));

for(const mode of ['leap','zero','shock','gap']){
 test('monthly forecast boundaries - '+mode,()=>{
 const inputs=Array.from({length:12},(_,i)=>({
   label:'2024-'+String(i+1).padStart(2,'0'),currency:'INR',digits:2,
   amount:mode==='leap'?new Date(Date.UTC(2024,i+1,0)).getUTCDate()*3:mode==='shock'&&i===8?3000:0,
   transactions:mode==='gap'&&i===7?0:1,
 }));
 const actual=answer(inputs,boundary,'UTC');
 if(mode==='gap')assert.ok(!actual.presentation && actual.answer.includes('six consecutive'));
 else {
   const p=actual.presentation.projection;
   assert.equal(p.month,'2025-02');
   assert.equal(p.value,mode==='leap'?'84.00':'0.00');
   assert.equal(p.low,p.value);
   assert.equal(p.high,mode==='shock'?'3000.00':p.value);
 }
 });
}

for(const mode of ['unsafe projection','duplicate month','invalid precision','negative sales','fractional receipt count']){
 test('isolate currency with '+mode,()=>{
   const window=range('UTC',new Date('2026-12-15T00:00Z'));
   const valid=Array.from({length:12},(_,i)=>({
     label:new Date(Date.UTC(2025,11+i,1)).toISOString().slice(0,7),
     currency:'INR',digits:2,amount:10*new Date(Date.UTC(2025,12+i,0)).getUTCDate(),transactions:1
   }));
   const bad=valid.map(row=>({...row,currency:'JPY',digits:0}));
   if(mode==='unsafe projection')bad.forEach(row=>{row.amount=Number.MAX_SAFE_INTEGER});
   if(mode==='duplicate month')bad.push({...bad[5],amount:900});
   if(mode==='invalid precision')bad[4].digits=6;
   if(mode==='negative sales')bad[3].amount=-7;
   if(mode==='fractional receipt count')bad[5].transactions=1.5;
   const result=answer([...bad,...valid],window,'UTC');
   assert.match(result.answer,/JPY.*(?:unavailable|exceeds supported precision)/);
   assert.equal(result.presentation.currency,'INR');
   assert.deepEqual(result.presentation.projection,{month:'2027-01',value:'310.00',low:'310.00',high:'310.00'});
   assert.equal(result.presentations,undefined);
 });
}
