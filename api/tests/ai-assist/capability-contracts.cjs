'use strict';

// Run from a clean checkout. All operations here are schema checks or local
// permission predicates. No test command is submitted to a business handler.
const assert = require('node:assert/strict');
const Ajv = require('ajv');
const path = require('node:path');
const fs = require('node:fs');
const contract = require('../../src/services/ai-assist-capability-contract');
const {reportCapabilities,reportGates,availableReports} = require('../../src/services/ai-assist-report-capabilities');
const registry = require('../../src/services/ai-assist-action-registry');
const validate = require('./discovery-contract.cjs')(require('../../../docs/openapi.json'));
const ajv = new Ajv();
const reports = Object.keys(reportCapabilities).map(contract.report);
const entries = registry.manifest();
const actions = entries.map(contract.action);
const basket = require('../../src/services/ai-assist-basket-catalog');
const enquiries = basket.available({basketAllowed:true,basketPriceAllowed:true}).map(basket.entry);
const envelope = {type:'success',data:{version:3,mode:'ask',reports,actions,enquiries}};
validate(envelope);
for (const extra of [{executionUrl:'invalid'}, {permissions:null}, {outputSchema:undefined}]) {
  const invalid = structuredClone(envelope);
  Object.assign(invalid.data.actions[0],extra);
  assert.throws(()=>validate(invalid),assert.AssertionError);
}
for (const name of ['constructor','__proto__','unknown']) {
  assert.throws(()=>contract.report(name),/Unclassified/);
  assert.equal(contract.verifyReport(name,{answer:'yes'}),false);
}
const cases = [];
for (const item of [...reports,...actions]) {
  const {name,parameters,permissions,id} = item;
  assert.equal(id,(item.intent?'report.':'action.')+name);
  for (const file of item.testReferences) assert.ok(fs.existsSync(path.resolve(__dirname,'../../..',file)),file);
  const check = ajv.compile(parameters);
  const input = Object.fromEntries(parameters.required.map(k=>[k,parameters.properties[k].enum?.[0]||'Sample']));
  assert.ok(check(input),id);
  for (const field of parameters.required) {
    const missing = {...input};
    delete missing[field];
    assert.ok(!check(missing),id);
  }
  const rejected = ['branch_id','company_id','permissions','approval','endpoint','token'];
  for (const field of rejected) assert.ok(!check({...input,[field]:'override'}),id);
  const omitted = [];
  if (item.intent) {
    assert.deepEqual(permissions,reportGates[name]);
    const gates = Object.fromEntries(permissions.map(k=>[k,true]));
    assert.ok(availableReports(gates)[name]);
    for (const gate of permissions) {
      for (const value of [false,undefined,1,'true']) assert.ok(!availableReports({...gates,[gate]:value})[name]);
      omitted.push(gate);
    }
    const accepts = ajv.compile(item.outputSchema);
    if(name==='stockValuation'){
      assert.deepEqual(item.components,['Answer','Clarification','Metrics','Chart','Table']);
      assert.ok(item.userActions.includes('Download filtered CSV'));
      const valuation={count:1,digits:2,currency:'INR',fullNote:'Current outlet'};
      const presentation={version:1,title:'Stock',layout:'visitHistory',paginate:true,valuation,
        itemIds:['a'.repeat(24)],columns:['Name','SKU','Group','Quantity','Price (INR)','Cost (INR)','Retail (INR)','Status'],
        rows:[['Tea','T','Drinks','1','2','2.00','—','Check retail']]};
      const packet={intent:item.intent,presentation,pageHashes:['a'.repeat(64)]};
      assert.ok(accepts(packet));
      contract.checkReportViews(packet);
      for(const change of [{itemIds:['missing']},{itemIds:Array(2).fill(presentation.itemIds[0])},
          {valuation:{...valuation,digits:5}},{valuation:{...valuation,currency:'inr'}},{layout:'other'},
          {rows:[['incomplete']]},{paginate:false}]){
        const invalid={...packet,presentation:{...presentation,...change}};
        assert.equal(accepts(invalid),false);
        assert.throws(()=>contract.checkReportViews(invalid),{code:'ASSIST_INVALID_REPORT'});
      }
      assert.equal(accepts({...packet,pageHashes:['short']}),false);
      for(const pageHashes of [null,[],['short'],['a'.repeat(64),'b'.repeat(64)]]){
        assert.throws(()=>contract.checkReportViews({...packet,pageHashes}),{code:'ASSIST_INVALID_REPORT'});
      }
    }
    if (reportCapabilities[name].seriesAxis) {
      const axis=reportCapabilities[name].seriesAxis;
      const ticks={day:['2024-02-29','2024-03-01'],hour:['00:00','23:00'],weekday:['Monday','Sunday']}[axis];
      const invalid={day:'2024-02-30',hour:'24:00',weekday:'Today'}[axis];
      const trends=require('../../src/services/ask-posnic-trends.service');
      const build=rows=>({intent:item.intent,...trends.answer(rows,axis,'month','UTC')});
      const rows=['JPY','INR','KWD','CLF'].flatMap((currency,i)=>ticks.map((label,j)=>({
        label,currency,digits:[0,2,3,4][i],amount:j?2:4,transactions:j?1:3,
      })));
      for (const sample of [[],rows.slice(0,2),rows]) {
        const result=build(sample);
        contract.checkReportViews(result);
        assert.ok(accepts(result),id);
        assert.ok(contract.verifyReport(name,result),id);
      }
      for (const change of [
        p=>p.presentations.push(p.presentations[0]),
        p=>p.metrics[0].value='0',
        p=>p.presentations[1].rows.reverse(),
        p=>p.presentations[2].rows[1][0]=ticks[0],
        p=>p.presentations[3].rows[1][0]=invalid,
        p=>p.presentations[0].rows[0][1]=1.1,
        p=>p.presentations[2].rows[0][2]=0,
        p=>p.presentations[0].currency='USD',
        p=>p.presentations[0].stats[0][1]='99',
        p=>p.presentations[1].stats[1][1]++,
        p=>p.presentations[2].stats[2][1]='2.000',
        p=>p.presentations[3].stats.push(['Highest sales','Wrong']),
      ]) {
        const packet=build(rows);
        change(packet);
        assert.equal(contract.verifyReport(name,packet),false,id);
        assert.throws(()=>contract.checkReportViews(packet),{code:'ASSIST_INVALID_REPORT'});
      }
    }
    const view={version:1,title:'Totals',columns:['Metric','Value'],rows:[['Profit',12]]};
    for (const [body,expected] of [
      [{answer:'Done'},true],[{summary:'Result'},true],[{presentation:view},true],
      [{presentations:[view,view]},true],[{presentation:{...view,rows:[],note:'No records'}},true],
      [{answer:'Done',presentation:{...view,rows:[]}},false],
      [{answer:'Done',presentations:[view,{...view,version:2}]},false],
      [{summary:'Result',presentation:{...view,rows:[['Profit',{}]]}},false],
      [{presentation:{...view,columns:['Only']}},false],[{presentations:[]},false],
      [{answer:'No records',presentations:[]},true],
      [{presentation:{...view,chartColumn:1,stats:[['Sales',0],['Gross','INR 12.00']]}},true],
      [{presentation:{...view,chartColumn:null,stats:[],paginate:false}},true],
      [{presentation:view,split_amounts:{methods:['Cash','Card']}},false],
      [{presentations:[view],cash_review:{}},false],
      ...[{note:1},{paginate:'true'},{chartColumn:0},{chartColumn:1.5},{chartColumn:11},
          {stats:[['Profit']]},{stats:[['Profit',null]]},{stats:[[' ',0]]},{stats:[['Profit',' ']]},
          {stats:Array(9).fill(['Profit',1])}].map(patch=>[{presentations:[view,{...view,...patch}]},false]),
      [{intent:'different',answer:'Done'},false],[{answer:' '},false],[{presentation:{}},false],[{},false],
    ]) {
      const reply = {intent:item.intent,...body};
      // A generic two-column profit table is not a valid sales series.
      const valid = expected && !(reportCapabilities[name].seriesAxis && (body.presentation || body.presentations?.length));
      assert.equal(accepts(reply),valid,id);
      assert.equal(contract.verifyReport(name,reply),valid,id);
    }
    for (const rows of [[['Profit',NaN]],[['Profit',Infinity]],[['Profit',1,2]],Array(101).fill(['Profit',1])]) {
      const data={intent:item.intent,answer:'Done',presentation:{...view,rows}};
      assert.equal(contract.verifyReport(name,data),false,id);
      assert.throws(()=>contract.checkReportViews(data),{code:'ASSIST_INVALID_REPORT'});
    }
    item.permissions.length=0;
    assert.deepEqual(contract.report(name).permissions,reportGates[name]);
    item.permissions=contract.report(name).permissions;
  } else {
    const entry = entries.find(e=>e.name===name);
    const parity=(args,expected)=>{
      assert.equal(check(args),expected,id+' discovery '+JSON.stringify(args));
      assert.equal(!!registry.decode({name,input:args},entry.inputSchema.json),expected,id+' decoder '+JSON.stringify(args));
    };
    parity(input,true);
    for(const invalid of [null,[],false,1,'', {...input,unknown:'x'}])parity(invalid,false);
    for(const [key,field] of Object.entries(parameters.properties)){
      for(const valid of field.enum||['Two bottles'])parity({...input,[key]:valid},true);
      for(const invalid of ['', '  ', '\n',false,1,{},[],null,...(field.enum?['invalid']:[])])
        parity({...input,[key]:invalid},false);
    }
    if(name==='receipt_review'){
      for(const operation of ['editor','return'])for(const target of ['current','latest']){
        const args={operation,target,goods:'2 pens and one tea'};
        parity(args,operation==='return');
        const tool=registry.tools(operation,new Set([target])).operations.find(t=>t.toolSpec.name===name);
        assert.equal(!!registry.decode({name,input:args},tool.toolSpec.inputSchema.json),operation==='return');
      }
    }
    const allowed = deny=>registry.available({
      enabled:true,actions:entry.action && deny!==entry.action?[entry.action]:[],
      permissions:(resource,op)=>resource+'.'+op!==deny,
      checks:Object.fromEntries(entry.checks.map(key=>[key,()=>'policy.'+key!==deny])),
    }).includes(name);
    assert.ok(allowed(null),id);
    for (const gate of [...permissions,...(entry.action?[entry.action]:[])]) {
      assert.ok(!allowed(gate),id+' '+gate);
      omitted.push(gate);
    }
    assert.equal(contract.action({...entry,executionUrl:'invalid'}).executionUrl,undefined);
  }
  cases.push({id,omitted,rejected,required:parameters.required});
}
const boundaries=[];
for (const [name,limit] of [
  ['teamSales',10000],['employeeLeader',10000],['supplierPerformance',1000],
  ['lateSuppliers',1000],['reconcileTenders',1500],['stockValuation',500],
]) {
  const intent=reportCapabilities[name].intent;
  const presentation={version:1,title:'Report',columns:['Name','Amount'],paginate:true,
    rows:Array(limit).fill(['Product',2])};
  const reply={intent,presentation};
  contract.checkReportViews(reply);
  presentation.rows.push(['Excess',1]);
  assert.throws(()=>contract.checkReportViews(reply),{code:'ASSIST_INVALID_REPORT'});
  presentation.rows=[];
  reply.answer='No records';
  contract.checkReportViews(reply);
  assert.equal(presentation.note,'No rows to display.');
  if (intent==='stock_valuation')
    assert.throws(()=>contract.checkReportViews({...reply,breakdown:{...presentation,rows:[[1]]}}),
      {code:'ASSIST_INVALID_REPORT'});
  boundaries.push({name,limit,rejected:limit+1});
}
for (const width of [9,11]) {
  const reply={intent:'stock_movements',stock_direction:'outliers',employee_ids:width===11?['test']:[],
    presentation:{version:1,title:'Adjustments',layout:'visitHistory',columns:Array(width).fill('Column'),
      rows:[Array(width).fill(1)]}};
  contract.checkReportViews(reply);
  reply.presentation.columns.push('Excess');
  reply.presentation.rows[0].push(1);
  assert.throws(()=>contract.checkReportViews(reply),{code:'ASSIST_INVALID_REPORT'});
}
process.stdout.write(JSON.stringify({reports,actions,enquiries,cases,boundaries},null,2));
