'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/static/script/js/core/ai-assist-widget.js'),'utf8');
const start=source.indexOf('function rankedShares(');
const end=source.indexOf('function drawPareto(',start);
assert.ok(start>=0 && end>start);
const shares=vm.runInNewContext('('+source.slice(start,end)+')');
const {answer}=require('../../src/services/ai-assist-category-revenue');
const group=(amounts,code='INR',digits=2)=>({
  rows:amounts.map((amount,i)=>({label:'Category '+i,id:i,amount,units:1})),
  code,digits,total:Number(amounts.reduce((sum,v)=>sum+v,0).toFixed(digits)),payable:null
});
const chart=amounts=>answer({groups:[group(amounts)]},'today').presentation;

test('concentration uses every page and keeps currency groups separate',()=>{
  const pages=answer({groups:[group(Array(501).fill(2)),group([1.111,0.001],'KWD',3)]},'today').presentations;
  const ranked=shares(pages[0],pages,1);
  assert.equal(ranked.cutoff,401);
  assert.equal(ranked.points.at(-1).value,491*200);
  assert.equal(ranked.points.at(-1).amount,501*200);
  assert.equal(shares(pages[1],pages,1),undefined);
  assert.equal(shares(pages[2],pages,1).total,1112);
  for(const invalid of [[pages[0]],[pages[1],pages[0]],[...pages,pages[1]]])
    assert.equal(shares(pages[0],invalid,1),undefined);
});

test('ranked sales compare the exact threshold before rounding and retain ties and zero rows',()=>{
  for(const [amounts,cutoff] of [[[8,2,0],1],[[799.99,200.01],2],[[.01,.01,.01],3],[[1,1,1,1,1],4]]){
    const view=chart(amounts), result=shares(view,[view],1);
    assert.equal(result.cutoff,cutoff);
    assert.equal(result.points.length,amounts.length);
    assert.equal(result.points.at(-1).amount,result.total);
  }
  for(const amounts of [[0,0],[5,-1],[3]])assert.equal(chart(amounts).ranking,undefined);
});

test('invalid rankings fall back to the ordinary report',()=>{
  for(const values of [[8,1],[10,-1],[2,8],[8.001,1.999],[NaN,2],[Infinity,2],['8',2]]){
    const v=chart([8,2]);
    values.forEach((value,i)=>v.rows[i][1]=value);
    assert.equal(shares(v,[v],1),undefined);
  }
});
test('category labels distinguish older receipts without exposing internal keys',()=>{
  const data=group([220,60]);
  data.rows[0].label=data.rows[1].label='Drinks';
  data.rows[0].id='a'.repeat(24);
  data.rows[1].id='name:Drinks';
  const result=answer({groups:[data]},'today');
  assert.deepEqual(result.presentation.rows,[['Drinks',220,78.57,1],['Drinks (name only)',60,21.43,1]]);
  assert.match(result.answer,/Drinks led with 220/);
  assert.doesNotMatch(JSON.stringify(result),/name:Drinks|a{24}/);
});

test('distinct category records with matching names keep unique report labels',()=>{
  const data=group([10,8,2,1,1]);
  data.rows.forEach((row,i)=>{row.label=['Tea','Tea','Tea (1)','Tea','Tea (name only)'][i]});
  data.rows[3].id='name:Tea';
  const rows=answer({groups:[data]},'today').presentation.rows;
  assert.deepEqual(rows.map(row=>row[0]),['Tea (2)','Tea (3)','Tea (1)','Tea (name only) (1)','Tea (name only)']);
  assert.deepEqual(rows.map(row=>row[1]),[10,8,2,1,1]);
});
