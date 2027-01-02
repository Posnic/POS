'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const moment=require('moment-timezone');
const {ObjectId}=require('mongodb');

// Exercise the signed-in HTTP route, including its local shortcuts. The
// provider only sees synthetic prompts. Never send actual staff records.
module.exports=async function operatorReports(t,{db,scope,otherBranch,owner,post,staffToken}){
  const dir=process.env.ASSIST_OPERATOR_PROOF;
  const live=process.env.ASSIST_OPERATOR_LIVE==='1';
  const ai=require('../../src/services/ai.service');
  const model='global.amazon.nova-2-lite-v1:0';
  if(live)Object.assign(process.env,{POSNIC_MANAGED_AI_PROVIDER:'bedrock',
    POSNIC_AI_ASSIST_INCLUDED_BEDROCK:'1',POSNIC_MANAGED_AI_MODEL:model});
  const river='river+pos@example.invalid';
  const names=[river,'river','Riverdale','அருண்','Asha','Card'];
  const ids=names.map(()=>new ObjectId());
  const users=db.collection('users');
  await users.updateOne({_id:owner},{$set:{'access.report.read':true}});
  await users.insertMany(names.map((username,i)=>({_id:ids[i],license:scope.license,username,
    isActive:true,status:'active',branch_access:[{branch_id:scope.branch_id}]})));
  t.after(()=>users.deleteMany({_id:{$in:ids}}));
  const sales=db.collection('sales');
  const at=moment.tz('Asia/Kolkata').startOf('day').subtract(1,'day').hour(13).toDate();
  await sales.insertMany(names.flatMap((name,i)=>['Cash','Card','UPI','Cash'].map((payment_mode,k)=>({
    ...scope,...(k===3?{branch_id:otherBranch}:{}),sales_id:'STAFF-'+i+'-'+k,
    user_id:k===1?String(ids[i]):ids[i],sale_process:'Add',payment_status:'Paid',payment_mode,
    items_total:100*(i+1)+k*12+1,date:at,
  }))));
  const snapshot=async()=>sales.find({license:scope.license}).sort({sales_id:1}).toArray();
  const before=await snapshot();
  const cases=[
    ['Show sales by '+river+' yesterday',0],
    ['Cash only',0,'cash',true],
    ['How about card instead?',0,'card',true],
    ['All payment methods',0,null,true],
    ['How much did Riverdale sell yesterday?',2],
    ['What did cashier Riverdale ring up yesterday?',2],
    ['How much did river ring up on the till yesterday?',1],
    ['Yesterday how much business did '+river+' bring in?',0],
    ['How much did Asha take in cash yesterday?',4,'cash'],
    ['Yesterday, what were the card takings for cashier Card?',5,'card'],
    ['Show cash sales by cashier Card yesterday',5,'cash'],
    ['कल Asha ने कितनी बिक्री की?',4],
    ['Kal Asha ne kitni sales ki?',4],
    ['Asha ki kal ki cash sales kitni thi?',4,'cash'],
    ['நேற்று அருண் எவ்வளவு விற்பனை செய்தார்?',3],
    ['நேற்று அருண் cash sales எவ்வளவு?',3,'cash'],
    ['What were அருண்’s sales yesterday?',3],
    ['Sales by cashier அருண் yesterday',3],
  ];
  let row,conversation,calls=0;
  const results=[];
  const invoke=ai.PROVIDERS.bedrock;
  t.mock.method(ai.PROVIDERS,'bedrock',async input=>{
    assert.ok(live && ++calls<=cases.length*2);
    assert.equal(input.model,model);
    const event={model,tools:input.tools?.map(x=>x.toolSpec.name)};
    row.calls.push(event);
    const start=performance.now();
    try{
      const reply=await invoke(input);
      Object.assign(event,{text:reply.text,input:reply.tokensIn,output:reply.tokensOut});
      return reply;
    }catch(error){event.failure=error.name;throw error;}
    finally{event.ms=Math.round(performance.now()-start);}
  });
  const file=path.join(dir,'results.json');
  fs.writeFileSync(file,JSON.stringify({cases,before}),{flag:'wx'});
  for(const [question,index,tender,follow] of cases){
    const receipts=before.filter(r=>String(r.branch_id)===String(scope.branch_id) &&
      String(r.user_id)===String(ids[index]) && (!tender || r.payment_mode.toLowerCase()===tender));
    const amount=receipts.reduce((sum,r)=>sum+r.items_total,0).toFixed(2);
    const expected={employee:names[index],period:'yesterday',tender:tender||null,amount,bills:receipts.length};
    row={question,follow:!!follow,expected,calls:[]};
    results.push(row);
    const start=performance.now();
    const reply=await post('ask',{question,...(follow?{conversation_id:conversation}:{})});
    conversation=reply.conversation_id;
    row.ms=Math.round(performance.now()-start);
    row.actual={answer:reply.answer,intent:reply.intent,employee:reply.employee_name,period:reply.period,
      tender:reply.scope?.tender||null,metrics:reply.metrics};
    row.pass=reply.intent==='employee_sales' && reply.employee_id===String(ids[index]) &&
      reply.employee_name===expected.employee && reply.period===expected.period &&
      row.actual.tender===expected.tender && reply.scope?.branch_id===String(scope.branch_id) &&
      reply.metrics?.[0]?.value==='INR '+amount &&
      reply.answer.endsWith('INR '+amount+' across '+expected.bills+(expected.bills===1?' bill.':' bills.'));
    fs.writeFileSync(file,JSON.stringify({cases,before,results},null,2));
  }
  await post('ask',{question:cases[0][0]},{bearer:staffToken,status:403});
  const after=await snapshot();
  assert.deepEqual(after,before);
  fs.writeFileSync(file,JSON.stringify({live,cases,before,results,after,denied:403},null,2));
  assert.ok(!results.some(r=>r.calls.some(c=>c.failure)));
  assert.deepEqual(results.filter(r=>!r.pass).map(r=>r.question),[]);
};
