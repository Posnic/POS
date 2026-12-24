'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');

// Validate recorded wire responses against the same contract a client consumes.
// Never execute model-supplied JSON or fetch remote schema references.
module.exports = function discoveryContract(spec) {
  const ajv = new Ajv();
  const operation = spec.paths['/ask-posnic/capabilities'].get;
  const validate = ajv.compile(operation.responses[200].content['application/json'].schema);
  return response => {
    assert.ok(validate(response), ajv.errorsText(validate.errors));
    const { mode, reports, actions } = response.data;
    if (mode === 'read') assert.equal(actions.length, 0, 'Read-only mode advertised a write');
    for (const entries of [reports, actions]) {
      const names = entries.map(entry => entry.name.trim());
      assert.ok(names.every(Boolean), 'Missing capability name');
      assert.equal(new Set(names).size, names.length, 'Duplicate capability name');
    }
    if(response.data.version===3){
      const {enquiries}=response.data;
      assert.equal(new Set([...reports,...actions,...enquiries].map(e=>e.id)).size,reports.length+actions.length+enquiries.length);
      for(const entry of enquiries){
        assert.equal(entry.id,'basket.'+entry.name);
        assert.equal(entry.access,'read');
        assert.equal(entry.outletScope,'current');
        const check=ajv.compile(entry.parameters);
        const input={enquiry:entry.name,items:'2 Tea'};
        assert.ok(check(input));
        for(const items of ['',null,'  ','a'.repeat(501)])assert.ok(!check({...input,items}));
        assert.ok(!check({...input,outlet:'other'}));
        assert.ok(!check({...input,enquiry:'different'}));
      }
      const entries=[...reports,...actions];
      assert.equal(new Set(entries.map(e=>e.id)).size,entries.length);
      for(const entry of entries){
        assert.equal(entry.parameters.additionalProperties,false);
        assert.ok(entry.permissions.length && entry.validation.length);
        const check=ajv.compile(entry.outputSchema);
        assert.ok(!check({}) && !check({intent:entry.intent||entry.name,presentation:{}}));
        assert.ok(!check({intent:'different',answer:'Example'}));
        if(entry.intent)assert.ok(check({intent:entry.intent,answer:'Example'}));
        else for(const variant of entry.outputSchema.oneOf){
          const sample={answer:'Review'};
          for(const key of variant.required){
            const field=variant.properties[key];
            if(key==='action'){
              sample[key]={type:entry.name,label:'Open'};
              for(const invalid of [{type:'other',label:'Open'},{type:entry.name,label:''},{...sample[key],token:'unexpected'}])
                assert.ok(!check({...sample,action:invalid}));
              continue;
            }
            sample[key]=field.const??(field.type==='object'?{value:1}:'a'.repeat(24));
          }
          assert.ok(check(sample),ajv.errorsText(check.errors));
          for(const key of variant.required)assert.ok(!check({...sample,[key]:undefined}));
          for(const [key,field] of Object.entries(variant.properties))
            if(field===false)assert.ok(!check({...sample,[key]:'unexpected'}));
        }
      }
    }
    if(response.data.version>=2)for(const report of reports){
      assert.deepEqual(report.parameters.properties.report.enum,[report.name]);
      assert.equal(report.parameters.additionalProperties,false);
      const accepts=ajv.compile(report.parameters);
      const input={report:report.name};
      for(const field of report.parameters.required)if(field!=='report')input[field]='River';
      assert.ok(accepts(input),ajv.errorsText(accepts.errors));
      assert.ok(!accepts({...input,branch_id:'override'}));
      assert.ok(!accepts({...input,report:'other'}));
    }
    for (const action of actions) {
      assert.equal(action.parameters.type, 'object');
      ajv.compile(action.parameters);
    }
    return response.data;
  };
};
