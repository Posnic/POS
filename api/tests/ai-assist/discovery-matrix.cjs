// Run with node api/tests/ai-assist/discovery-matrix.cjs to inspect the current catalog.
// This checks planner discovery. The workflows suite exercises the HTTP handlers.
'use strict';
const path=require('node:path');
const root=path.resolve(__dirname,'../../..');
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {reportCapabilities,reportGates,availableReports}=require('../../src/services/ai-assist-report-capabilities');
const registry=require('../../src/services/ai-assist-action-registry');
const gates=Object.fromEntries(Object.values(reportGates).flat().map(k=>[k,true]));
const offered=(key,context)=>Object.hasOwn(availableReports(context),key);
const reports=Object.entries(reportCapabilities).map(([key,spec])=>{
  const required=reportGates[key];
  const granted=offered(key,Object.fromEntries(required.map(k=>[k,true])));
  const omitted=required.map(k=>{const ctx={...gates};delete ctx[k];return {gate:k,offered:offered(key,ctx)}});
  assert(granted && !omitted.some(x=>x.offered));
  return {key,intent:spec.intent,granted,omitted};
});
const actions=registry.manifest();
const context={enabled:true,actions:actions.map(a=>a.action).filter(Boolean),permissions:()=>true,checks:Object.fromEntries(actions.flatMap(a=>a.checks).map(k=>[k,()=>true]))};
const operations=actions.map(({name,permissions,checks,action})=>{
  const permits=patch=>registry.available({...context,...patch}).includes(name);
  const granted=permits({});
  const omitted=[...permissions.map(gate=>({gate,offered:permits({permissions:(r,v)=>r+'.'+v!==gate})})),
    ...checks.map(gate=>({gate,offered:permits({checks:{...context.checks,[gate]:()=>false}})}))];
  if(action)omitted.push({gate:action,offered:permits({actions:[]})});
  assert(granted && omitted.length && !omitted.some(x=>x.offered));
  return {key:name,intent:action||name,granted,omitted};
});
const files=['api/src/controllers/ask-posnic.controller.js','api/src/services/ask-posnic-routing.js','api/src/services/ai-assist-action-registry.js','api/src/services/ai-assist-report-capabilities.js','api/tests/ai-assist/workflows.test.cjs','api/tests/unit/services/ai-assist-report-discovery.test.js','api/tests/unit/services/ai-assist-action-registry.test.js','api/tests/unit/services/ask-posnic-routing.test.js'];
const hashes=Object.fromEntries(files.map(k=>[k,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,k))).digest('hex')]));
assert.deepEqual(availableReports({}),{});
process.stdout.write(JSON.stringify({reports,operations,hashes},null,2));
