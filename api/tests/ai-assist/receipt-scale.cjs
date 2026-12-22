'use strict';
// Run only through workflows.test.cjs against the suite's disposable database.
const assert=require('node:assert/strict');
const {ObjectId}=require('mongodb');
const fs=require('node:fs'),os=require('node:os');

module.exports=async function benchmark({db,scope,branch,otherBranch,post,operators,url}){
  assert.equal(db.databaseName,'assist_workflows');
  const size=Number(process.env.ASSIST_SCALE_SIZE||1000000);
  assert.ok([1000,100000,1000000].includes(size));
  const baseline=process.env.ASSIST_SCALE_BASELINE==='1';
  const sales=db.collection('sales');
  const foreign=new ObjectId();
  const now=process.env.ASSIST_SERIES_LOAD?Date.parse('2026-04-01T06:30:00Z'):Date.now()-10000;
  const start=require('moment-timezone')(now).tz('Asia/Kolkata').startOf('day').valueOf();
  const ids=Array.from({length:1000},()=>new ObjectId());
  const expected=[];
  const days=new Map();
  const dayMs=86400000;
  const labels=Array.from({length:30},(_,i)=>new Date(start-(i+1)*dayMs+43200000).toISOString().slice(0,10));
  let today=0,bills=0;
  for(let batch=0;batch<size;batch+=1000){
    const docs=[];
    for(let n=batch;n<batch+1000;n++){
      const amount=(n%195+5)*2,slot=n%20;
      const date=now-Math.floor((size-1-n)/10)*300000;
      const document={...scope,_id:new ObjectId(),date:new Date(date),sales_id:'S-'+n,
        sale_process:'Add',payment_status:'Paid',payment_mode:n%3?'Cash':'Card',currencyCode:'INR',currencyDigits:2,
        sales_total:amount,items_total:amount,items:[{item_id:ids[n%1000],item_name:'Pack '+(n%1000),
          item_quantity:2,item_price:amount/2,total_amount:amount}]};
      if(slot===19)document.branch_id=otherBranch;
      if(slot===18)document.license=foreign;
      if(slot===17)document.is_deleted=true;
      if(slot===16)document.training=true;
      if(slot===15)document.payment_status='Cancelled';
      if(slot===14)document.sale_process='KOT',document.payment_status='Pending';
      if(slot===13)document.sale_process='FullReturn';
      if(slot===12)document.branch_id=String(branch),document.license=String(scope.license);
      docs.push(document);
      if(slot<13){
        if((process.env.ASSIST_CALENDAR_SCALE || process.env.ASSIST_SERIES_LOAD) && date<start && date>=start-30*dayMs){
          const day=labels[Math.floor((start-date-1)/dayMs)];
          const [value,count]=days.get(day)||[0,0];
          days.set(day,[value+amount,count+1]);
        }
        if(date>=start){today+=amount;bills++;}
        if(n>=size-100)expected.unshift(document.sales_id);
      }
    }
    await sales.insertMany(docs);
  }
  const keys=baseline?{license:1,branch_id:1,date:-1}:{license:1,branch_id:1,date:-1,_id:-1};
  if(!baseline)assert.ok(require('../../src/models/sale.model').schema.indexes().some(([k])=>JSON.stringify(k)===JSON.stringify(keys)));
  await sales.createIndex(keys);
  const client=db.client;
  const captured=[];
  const onCommand=event=>{
    if(event.commandName==='aggregate' && event.command.aggregate==='sales')
      captured.push(event.command.pipeline);
  };
  const results={now,start,operators:operators.length,saleCountBefore:await sales.countDocuments({}),size,baseline,keys,bills,today,expected:expected.slice(0,4),runtime:{node:process.version,
    platform:process.platform,cpu:os.cpus()[0].model,cores:os.cpus().length,memory:os.totalmem(),
    mongo:(await db.admin().serverInfo()).version},workloads:[]};
  const persist=()=>fs.writeFileSync(process.env.ASSIST_RECEIPT_SCALE,JSON.stringify(results,null,2));
  const stats=times=>{
    const sorted=[...times].sort((a,b)=>a-b);
    return Object.fromEntries([50,95,99].map(q=>['p'+q,sorted[Math.ceil(q*sorted.length/100)-1]]));
  };
  if(process.env.ASSIST_SERIES_LOAD){
    await require('./concurrent-series.cjs')({db,sales,client,operators,branch,license:scope.license,days,post,results,persist});
  }else if(process.env.ASSIST_CALENDAR_SCALE){
    await require('./calendar-scale.cjs')({url,branch,operators,days,results,client});
  }else for(const question of ['last sale','give last 4 sales','Show total sales today']){
    const summary=question.startsWith('Show');
    const limit=question==='last sale'?1:4;
    async function execute(index){
      const begin=performance.now();
      const response=await post('ask',{question},{bearer:operators[index%operators.length]});
      const elapsed=Number((performance.now()-begin).toFixed(2));
      if(summary){
        assert.equal(response.sales_summary?.bills,bills,response.answer);
        assert.equal(response.sales_summary.amount.replaceAll(',',''),'INR '+today.toFixed(2));
      }else assert.deepEqual(response.recent_sales?.entries.map(e=>e.receipt),expected.slice(0,limit),response.answer);
      return {elapsed,answer:response.answer};
    }
    captured.length=0;
    client.on('commandStarted',onCommand);
    let warm;
    try{warm=await execute(0);}finally{client.off('commandStarted',onCommand);}
    const pipeline=captured.find(p=>p.some(s=>s.$match?.date));
    assert.ok(pipeline,'No sales aggregation captured');
    const explain=await sales.aggregate(pipeline,{maxTimeMS:30000}).explain('executionStats');
    const cursor=explain.stages?.[0]?.$cursor||explain;
    const {totalDocsExamined,totalKeysExamined,executionTimeMillis}=cursor.executionStats;
    const plan=JSON.stringify(cursor.queryPlanner.winningPlan);
    const record={question,warm,plan:{totalDocsExamined,totalKeysExamined,executionTimeMillis,
      stages:[...new Set([...plan.matchAll(/"stage":"([^"]+)"/g)].map(m=>m[1]))],
      indexes:[...new Set([...plan.matchAll(/"indexName":"([^"]+)"/g)].map(m=>m[1]))],
      pipeline:pipeline.map(stage=>Object.keys(stage)[0])},runs:[]};
    results.workloads.push(record);persist();
    if(!baseline && !summary)assert.ok(totalDocsExamined<=64,JSON.stringify(record.plan));
    for(const concurrency of [1,4]){
      const times=[];
      const count=baseline?4:32;
      for(let j=0;j<count;j+=concurrency){
        const group=await Promise.all(Array.from({length:concurrency},(_,i)=>execute(j+i)));
        times.push(...group.map(g=>g.elapsed));
      }
      record.runs.push({concurrency,times,...stats(times)});persist();
    }
  }
  results.saleCountAfter=await sales.countDocuments({});
  assert.equal(results.saleCountAfter,size);
  results.completed=true;
  persist();
};
