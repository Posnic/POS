'use strict';

// Run alongside capability-contracts.cjs. This test uses the published HTTP schema
// and a deterministic planner transport. Signed-in execution is in workflows.test.cjs.
const assert=require('node:assert/strict');
const Ajv=require('ajv');
// The standalone runner must never start a database connection.
const BaseModel=require('../../src/models/base.model');
BaseModel.prototype.initializeDB=async()=>{throw Error('Unexpected database access');};
const spec=require('../../../docs/openapi.json');
const {clarify}=require('../../src/services/ask-posnic-routing');
const contracts=require('../../src/services/ai-assist-capability-contract');
const {reportCapabilities}=require('../../src/services/ai-assist-report-capabilities');
const actions=require('../../src/services/ai-assist-action-registry');
const snapshots=require('../../src/services/ai-assist-outlet-reports');
const service=require('../../src/services/ai-assist-physical-stock');

async function run(){
  const output=spec.paths['/ask-posnic/capabilities'].get.responses[200].content['application/json'].schema;
  const v3=output.properties.data.oneOf.find(v=>v.properties.version.enum.includes(3));
  const ajv=new Ajv(), checks=[], selections=[];
  const required=('id name category description parameters outputSchema operations permissions subscription tenantScope '+
    'outletScope risk access approval validation executionHandler verificationHandler idempotency reversal dependencies '+
    'components userActions errors testReferences status').split(' ');
  for(const [kind,entries] of [['reports',Object.keys(reportCapabilities).map(contracts.report)],
      ['actions',actions.manifest().map(contracts.action)]]){
    const accepts=ajv.compile(v3.properties[kind].items);
    for(const record of entries){
      assert.ok(accepts(record),record.id);
      const missing=[];
      for(const field of required){
        const copy={...record};
        delete copy[field];
        assert.equal(accepts(copy),false,record.id+' requires '+field);
        if(field!=='dependencies')assert.ok(Array.isArray(record[field])?record[field].length:record[field],field);
        missing.push(field);
      }
      assert.equal(accepts({...record,execute:'unregistered'}),false);
      checks.push({id:record.id,missing});
    }
  }
  const q='Show stock count differences';
  for(const [question,grant,period,expected] of [[q,true,null,true],[q,false,null,false],
      [q,true,'last month',false],[q+' for product A',true,null,false],
      ['Record physical inventory counts',true,null,false]]){
    let offered=false;
    const result=await clarify(question,'report',{catalogReportAllowed:grant,reportAllowed:true},async request=>{
      offered=Boolean(JSON.parse(request.prompt).reports.countVariance);
      return {status:true,data:{text:JSON.stringify({toolUse:{name:'report',input:{report:'countVariance',period}}})}};
    });
    assert.equal(result.tool?.intent==='inventory_variance',expected,question);
    if(expected)assert.equal(offered,true);
    if(!grant)assert.equal(offered,false);
    selections.push({question,grant,period,offered,selected:result.tool?.intent||null});
  }
  for(const unsupported of [null,{},[q],' ',q.padEnd(1001),'Show stock discrepancies yesterday',
    'Inventory discrepancies at branch 2','Change counted stock to five']){
    assert.equal(snapshots.selectForQuestion(unsupported),undefined);
  }
  const entry=snapshots.selectForQuestion(q);
  assert.equal(entry,snapshots.find('inventory_variance'));
  assert.ok(Object.isFrozen(entry));
  assert.equal(snapshots.find('toString'),undefined);
  const req={assistAccess:{cloud:true},tenantContext:{branchId:'test-outlet',licenseId:'test-shop'},user:{_id:'test'}};
  const grants={catalogReportAllowed:true};
  const denials=[];
  const original=service.discrepancies;
  try{
    service.discrepancies=()=>{throw Error('Unexpected read');};
    for(const [reason,handler,access] of [['unregistered',{...entry},grants],['revoked',entry,{}],
      ['inherited',entry,Object.create(grants)],['not boolean',entry,{catalogReportAllowed:'true'}]]){
      await assert.rejects(snapshots.execute(req,q,{},handler,access),{statusCode:403});
      denials.push(reason);
    }
    for(const [reason,patch] of [['wrong intent',{intent:'stock_ageing'}],['another outlet',{scope:{branch_id:'elsewhere'}}],
      ['bad table',{presentation:{version:2}}],['mixed payment',{split_amounts:{}}]]){
      service.discrepancies=async()=>({intent:entry.intent,answer:'Report',...patch});
      await assert.rejects(snapshots.execute(req,q,{},entry,grants),{statusCode:409});
      denials.push(reason);
    }
  }finally{service.discrepancies=original;}
  const evidence={checks,selections,denials};
  if(process.argv[2])require('node:fs').writeFileSync(process.argv[2],JSON.stringify(evidence,null,2));
  console.log(checks.length,'contracts,',selections.length,'planner requests,',denials.length,'rejections');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
