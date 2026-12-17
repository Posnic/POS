'use strict';

jest.mock('../../../src/models/base.model', () => function MockBaseModel() {});
const {reportCapabilities,reportGates,availableReports} = require('../../../src/services/ai-assist-report-capabilities');
const {clarify} = require('../../../src/services/ask-posnic-routing');
const staff = require('../../../src/services/ai-assist-staff-activity');

const keys = Object.keys(reportCapabilities);
const grants = Object.fromEntries(Object.values(reportGates).flat().map(key => [key,true]));

test('the report catalog is immutable, complete and closed by default', () => {
  expect(Object.keys(availableReports(grants))).toEqual(keys);
  expect(availableReports()).toEqual({});
  expect(availableReports({})).toEqual({});
  expect(availableReports(Object.create(grants))).toEqual({});
  expect(Object.isFrozen(reportCapabilities)).toBe(true);
  expect(Object.isFrozen(reportGates)).toBe(true);
});

test.each(keys)('%s requires each current permission even when all other permissions are granted', key => {
  const spec = reportCapabilities[key];
  const expected = [spec.permission || 'reportAllowed'];
  if(key === 'tax') expected.push('taxReportAllowed');
  if(key === 'employee') expected.push('employeeReportAllowed');
  if(staff.supports(spec.intent)) expected.push('staffActivityAllowed');
  expect(reportGates[key]).toEqual(expected);
  expect(Object.isFrozen(spec)).toBe(true);
  expect(Object.isFrozen(reportGates[key])).toBe(true);
  expect(availableReports(Object.fromEntries(expected.map(gate => [gate,true])))[key]).toBe(spec.description);
  for(const gate of expected) {
    for(const invalid of [undefined,null,false,'false','true',1,{},Promise.resolve(true)]) {
      expect(Object.hasOwn(availableReports({...grants,[gate]:invalid}),key)).toBe(false);
    }
  }
});

test.each([{},Object.create(grants),{reportAllowed:'false'},{reportAllowed:1}])(
  'prior sales context and provider proposals cannot restore a missing permission %#',async context => {
    context.lastReport = {intent:'sales',period:'today'};
    for(const plan of [{report:'total',period:'today'},
      {toolUse:{name:'commerce_review',input:{reports:['salesByTender','dailyTrend'],period:'today'}}}]) {
      const requests=[];
      const result=await clarify('Daily sales and how people paid today','report',context,async request=>{
        requests.push(JSON.parse(request.prompt));
        return {status:true,data:{text:JSON.stringify(plan)}};
      });
      expect(result.tool).toBeUndefined();
      expect(result.suggestions).toEqual([]);
      for(const prompt of requests) {
        expect(Object.keys(prompt.reports || {})).toEqual([]);
        expect(prompt.lastReport).toBeFalsy();
      }
    }
  });
