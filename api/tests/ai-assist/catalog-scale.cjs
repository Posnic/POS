'use strict';

// Only called by the isolated HTTP workflow suite. Capture plans from the
// queries actually issued by the picker, never from an idealised substitute.
const assert=require('node:assert/strict');
const {ObjectId}=require('mongodb');
const fs=require('node:fs');
const os=require('node:os');

module.exports=async function catalogScale({db,scope,otherBranch,post,operators}) {
  assert.equal(db.databaseName,'assist_workflows');
  const items=db.collection('items');
  assert.equal(await items.countDocuments({}),0);
  const baseline=process.env.ASSIST_SCALE_BASELINE==='1';
  const result={baseline,operators:operators.length,node:process.version,mongo:(await db.admin().serverInfo()).version,
    cpu:os.cpus()[0].model,cores:os.cpus().length,stages:[]};
  const save=()=>fs.writeFileSync(process.env.ASSIST_CATALOG_SCALE,JSON.stringify(result,null,2));
  // Let the real model initialise this disposable shop. The baseline flag
  // changes assertions only and must be used against the previous source.
  await require('../../src/models/item.model').init();
  const indexes=await items.indexes();
  const cases=[['itemid','SKU-0812'],['sku','SUP-6201'],['barcode_id','0091234567890'],
    ['barcodes','ALT-0812'],['item_code','IT-3145'],['plu_code','002143'],['short_code','PL-901']];
  result.codeIndexes=indexes.filter(index=>cases.some(([field])=>field===Object.keys(index.key)[0]))
    .map(index=>index.name);
  assert.equal(result.codeIndexes.length,baseline?0:cases.length);
  const records=cases.map(([key,query],i)=>({...scope,_id:new ObjectId(),name:'Zinc '+i,
    [key]:key==='barcodes'?[query]:query,selling_price:30+i,available_quantity:12}));
  await items.insertMany(records.flatMap(row=>[row,{...row,_id:new ObjectId(),license:new ObjectId()},
    {...row,_id:new ObjectId(),branch_id:otherBranch},{...row,_id:new ObjectId(),is_deleted:true},
    {...row,_id:new ObjectId(),channel_off:['pos']}]));
  let turn=0;
  let count=await items.countDocuments({});
  for(const size of [100,1000,10000,100000]){
    while(count<size){
      const docs=[];
      while(count<size && docs.length<1000){
        const n=count++;
        docs.push({...scope,name:'Amber '+n+(n<98?' '+cases[n%cases.length][1]+' pack':''),
          itemid:'CAT-'+n,barcode_id:String(8000000000000+n),available_quantity:n%100,selling_price:n%97+1});
      }
      await items.insertMany(docs);
    }
    assert.equal(await items.countDocuments({}),size);
    const stage={size,searches:[]};
    result.stages.push(stage);
    for(const [key,query] of cases){
      const target=records.find(row=>Object.hasOwn(row,key));
      const run=async ()=>{
        const i=turn++;
        const start=performance.now();
        const {choices}=await post('cash-sales/search',{query},{bearer:operators[i%operators.length]});
        const elapsed=Number((performance.now()-start).toFixed(2));
        const rank=choices.findIndex(row=>row.id===String(target._id))+1;
        assert.ok(choices.length<=8 && choices.every(row=>row.name.startsWith('Amber ') || row.id===String(target._id)));
        if(!baseline)assert.equal(rank,1,key+' at '+size);
        return {elapsed,rank,names:choices.map(row=>row.name)};
      };
      const queries=[];
      const capture=({command})=>{if(command.find==='items')queries.push(command);};
      db.client.on('commandStarted',capture);
      let warm;
      try{warm=await run();}finally{db.client.off('commandStarted',capture);}
      assert.ok(queries.length);
      const plans=[];
      for(const {filter,sort,projection} of queries){
        const {executionStats:stats}=await items.find(filter,{sort,projection}).explain('executionStats');
        const indexes=[...new Set([...JSON.stringify(stats.executionStages).matchAll(/"indexName":"([^"]+)"/g)].map(m=>m[1]))];
        plans.push({documents:stats.totalDocsExamined,keys:stats.totalKeysExamined,ms:stats.executionTimeMillis,indexes});
      }
      const entry={key,query,warm,plans,runs:[]};
      stage.searches.push(entry);save();
      if(!baseline)assert.ok(plans.every(p=>p.documents<=10 && p.indexes.length),JSON.stringify(entry));
      for(const concurrency of [1,4]){
        const times=[];
        const samples=baseline?4:32;
        for(let i=0;i<samples;i+=concurrency){
          const group=await Promise.all(Array.from({length:concurrency},run));
          times.push(...group.map(row=>row.elapsed));
        }
        const sorted=[...times].sort((a,b)=>a-b);
        const percentiles=Object.fromEntries([50,95,99].map(p=>['p'+p,sorted[Math.ceil(samples*p/100)-1]]));
        entry.runs.push({concurrency,times,...percentiles});save();
      }
    }
  }
  assert.equal(await db.collection('sales').countDocuments({}),0);
  assert.equal(await items.countDocuments({}),count);
  const stats=await db.command({collStats:'items'});
  result.indexBytes=Object.fromEntries(result.codeIndexes.map(name=>[name,stats.indexSizes[name]]));
  result.completed=true;save();
};
