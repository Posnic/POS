'use strict';
const {rankReports,focusReports}=require('../../../src/services/ai-assist-report-ranking');
const {availableReports}=require('../../../src/services/ai-assist-report-capabilities');
const reports=availableReports({employeeReportAllowed:true,reportAllowed:true,taxReportAllowed:true});
function payload(question,extra={}){
 return {prompt:JSON.stringify({question,reports,...extra}),system:'router',tools:[
   {toolSpec:{name:'report',description:'report',inputSchema:{json:{properties:{report:{enum:Object.keys(reports)}}}}}},
   {toolSpec:{name:'clarify'}}]};
}
test('ranking preserves the authorized tool and report set without changing source definitions',()=>{
 const original=payload('What is my net tax due after input credits?');
 const before=JSON.stringify(original);
 const result=focusReports(original);
 const {reports:short,otherReportKeys}=JSON.parse(result.prompt);
 expect(Object.keys(short)[0]).toBe('tax');
 expect([...Object.keys(short),...otherReportKeys].sort()).toEqual(Object.keys(reports).sort());
 expect(result.tools[0].toolSpec.inputSchema).toBe(original.tools[0].toolSpec.inputSchema);
 expect(result.tools[1]).toBe(original.tools[1]);
 expect(JSON.stringify(original)).toBe(before);
 expect(result.prompt.length).toBeLessThan(original.prompt.length);
});
test('an inaccessible capability cannot appear through a discovery synonym',()=>{
 const available=availableReports({taxReportAllowed:false});
 expect(rankReports(available,'show net tax payable and GST credits')).not.toContain('tax');
});
test.each([
 ['இந்த மாதம் கடை செலவுகளுக்கு முன் கிடைத்த லாபம்', 'before shop expenses'],
 ['இந்த மாதம் கடை செலவுகளுக்குப் பிறகு லாபம்', 'after shop expenses'],
 ['What was left before shop expenses after goods costs?', 'before shop expenses'],
 ['How much profit after overheads?', 'after shop expenses'],
])('narrow earnings tools retain the right basis for %s',(question,phrase)=>{
 const source=payload(question,{reports:{grossProfit:'Gross',netProfit:'Net'}});
 const focused=focusReports(source);
 expect(focused.system).toContain(phrase);
 expect(focused.tools).toBe(source.tools);
 expect(focused.prompt).toBe(source.prompt);
 expect(focusReports(payload(question,{reports:{netProfit:'Net'}})).system).toBe('router');
});
test('time intervals and customer frequency stay separate from scope',()=>{
 const monthly=focusReports(payload('கடந்த ஆண்டு மாதந்தோறும் வருவாய் என்ன?'));
 expect(monthly.system).toContain('monthlyTrend');
 expect(rankReports(reports,'மாதம் மாதமாக வருவாய் போக்கை')[0]).toBe('monthlyTrend');
 const count=focusReports(payload('Is mahine repeat customers kitne hain?',{reports:{segments:'Frequency'}}));
 expect(count.system).toContain('this month');
 expect(count.system).toContain('Count repeat customers');
 expect(focusReports(payload('Ippothu stock?',{reports:{stockHealth:'Inventory'}})).system).toContain('snapshot');
});
test('a newly registered capability can surface without an alias',()=>{
 expect(rankReports({...reports,bakery:'Sourdough fermentation readiness'},'Check sourdough fermentation')[0]).toEqual('bakery');
});
test('ambiguous requests, narrow scopes and followups leave discovery untouched',()=>{
 for(const source of [payload('can you'),payload('tax due and credits',{reports:{tax:'GST'}}),
  payload('tax due and credits',{lastReport:{intent:'sales'}}),{...payload('a'),prompt:'bad'}]){
  expect(focusReports(source)).toBe(source);
 }
});
