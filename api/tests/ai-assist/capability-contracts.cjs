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
const envelope = {type:'success',data:{version:3,mode:'ask',reports,actions}};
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
    for (const [body,expected] of [
      [{answer:'Done'},true],[{summary:'Result'},true],[{presentation:{version:1,rows:[]}},true],
      [{intent:'different',answer:'Done'},false],[{answer:' '},false],[{presentation:{}},false],[{},false],
    ]) {
      const reply = {intent:item.intent,...body};
      assert.equal(accepts(reply),expected,id);
      assert.equal(contract.verifyReport(name,reply),expected,id);
    }
    item.permissions.length=0;
    assert.deepEqual(contract.report(name).permissions,reportGates[name]);
    item.permissions=contract.report(name).permissions;
  } else {
    const entry = entries.find(e=>e.name===name);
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
process.stdout.write(JSON.stringify({reports,actions,cases},null,2));
