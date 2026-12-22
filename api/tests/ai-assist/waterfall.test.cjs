'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/static/script/js/core/ai-assist-widget.js'),'utf8');
const start=source.indexOf('function waterfallSteps(');
// Stop at this helper's own closing brace. Other chart helpers can follow it.
const end=source.indexOf('\n    }',start);
assert.ok(start>=0 && end>start);
const steps=vm.runInNewContext('('+source.slice(start,end+6)+')');
const build=(start,end,values,currencyDigits=2)=>steps({
  rows:values.map((value,i)=>['Line '+i,value]),currencyDigits,waterfall:{unit:'local',start,end}
},1);

test('profit bridge crosses zero and preserves a flat component',()=>{
  const bridge=build(-80,20,[130,0,-30]);
  assert.deepEqual(Array.from(bridge,s=>[s.from,s.to]),[[0,-8000],[-8000,5000],[5000,5000],[5000,2000],[0,2000]]);
  assert.ok(build(0,0,[0,0]).every(s=>s.from===0 && s.to===0));
});

test('profit bridge handles zero, two, three and four decimal currencies',()=>{
  for(const digits of [0,2,3,4]){
    const factor=10**digits;
    assert.equal(build(1,1+1/factor,[1/factor],digits).at(-1).to,factor+1);
  }
  assert.equal(build(0,0.3,[0.1,0.2]).at(-1).to,30);
});

test('unreconciled, incomplete or invalid series cannot offer a waterfall',()=>{
  for(const values of [[],[NaN],[Infinity],[null],['1'],[0.001],[1,1],Array(13).fill(0)])
    assert.equal(build(0,0,values),null);
  assert.equal(build(0,0,[1,-1],5),null);
  assert.equal(build(Number.MAX_SAFE_INTEGER,0,[-Number.MAX_SAFE_INTEGER]),null);
  assert.equal(build(1,0,[0]),null);
});

test('profit margins round exact ties away from zero across currency scales',()=>{
  const {explain}=require('../../src/services/ai-assist-profit-drivers');
  for(const currencyDigits of [0,2,3,4]){
    const unit=10**currencyDigits;
    const data=(profit,revenue=20000)=>({currency:{currencyDigits},bills:1,revenue:revenue/unit,
      cogs:(revenue-profit)/unit,gross_profit:profit/unit,net_profit:profit/unit});
    for(const gross of [false,true]){
      const stats=(a,b)=>explain(a,b,gross).presentations[0].stats;
      assert.deepEqual(stats(data(201),data(-201))[3],[gross?'Gross margin':'Net margin','1.01% → -1.01%']);
      assert.equal(stats(data(0),data(-1,30000))[3][1],'0.00% → 0.00%');
      assert.equal(stats(data(0,0),data(1)).length,3);
      assert.equal(stats(data(1),data(-20,-10)).length,3);
    }
  }
});
