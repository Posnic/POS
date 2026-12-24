'use strict';
// Run against a disposable Mongo instance. Store source strings to let an
// independent decimal implementation check every case without JS floats.
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient}=require('mongodb');
const assert=require('node:assert/strict');
const {writeFileSync}=require('node:fs');
const {toMinor}=require('../../src/utils/currency');
async function main(){
 const server=await MongoMemoryServer.create();
 const client=new MongoClient(server.getUri());
 try{
  const {employeeAmounts}=require('../../src/services/ai-assist-employee-amounts');
  const collection=client.db('fixture').collection('receipts');
  const settings=[
   {currencyCode:'INR',currencyDigits:2},{currencyCode:'KWD',currencyDigits:3},
   {currencyCode:'JPY',currencyDigits:0},{currencyCode:'CLF',currencyDigits:4},
   {currencyCode:'USD',currency_digits:1},{currencyCode:'KWD'},
   {currencyCode:'JPY'},{currencyCode:'USD'},{currencyCode:''},{}
  ];
  const branch={currencyCode:'USD',currencySymbol:'$',currencyDigits:3};
  const docs=[];
  for(const spec of settings){
   for(const base of [0,1,15,101,99999]){
    for(const tail of ['00000','49999','50000','05000','00500','00499','00501','00050','00005','99999']){
     const text=base+'.'+tail;
     docs.push({...spec,_id:docs.length,text,amount:Number(text)});
    }
   }
  }
  await collection.insertMany(docs);
  const actual=await collection.aggregate([...employeeAmounts(branch),{$sort:{_id:1}}]).toArray();
  assert.equal(actual.length,docs.length);
  const rows=actual.map((r,i)=>{
   const {amount,...source}=docs[i];
   const expectedDigits=[2,3,0,4,1,3,0,3,3,3][Math.floor(i/50)];
   assert.equal(r.currencyDigits,expectedDigits);
   const settings={currencyDigits:expectedDigits};
   const expected=toMinor(source.text,settings);
   assert.equal(toMinor(r.amount.toString(),settings),expected,JSON.stringify(source));
   return {source,digits:r.currencyDigits,result:r.amount.toString()};
  });
  if(process.env.STAFF_MATRIX)writeFileSync(process.env.STAFF_MATRIX,JSON.stringify({branch,rows},null,2));
  console.log('Verified employee receipt rounding on',rows.length,'amounts');
 }finally{
  await client.close();
  await server.stop();
 }
}
main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
