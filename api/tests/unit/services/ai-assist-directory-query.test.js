const directory=require('../../../src/services/ai-assist-directory-query');
const {reportCapabilities}=require('../../../src/services/ai-assist-report-capabilities');
const reports=Object.keys(reportCapabilities).map(name=>({name}));
const actions=require('../../../src/services/ai-assist-action-registry').manifest();

test('directory includes each registered operation under at least one business area',()=>{
  const seen=new Set();
  for(const area of ['Sales','Inventory','Customers','Products','Purchasing','Employees','Finance','Payments','Promotions','Pricing','Loyalty','Cash Book','Business']){
    const query=directory.request('What can you do with '+area+'?');
    expect(query.area).toBe(area);
    const result=directory.filter({reports,actions},query,reportCapabilities);
    for(const entry of [...result.actions,...result.reports])seen.add(entry);
  }
  expect([...actions,...reports].filter(r=>!seen.has(r))).toEqual([]);
});
test('a new report can opt into multiple areas and still requires a catalog grant',()=>{
  const report={name:'regionalDemand'};
  const registry={regionalDemand:{topics:['Sales','Inventory']}};
  for(const area of ['sales','stock']){
    const query=directory.request('Which '+area+' reports can I use?');
    for(const allowed of [[],[report]])
      expect(directory.filter({reports:allowed,actions},query,registry)).toEqual({reports:allowed,actions:[]});
  }
});
test.each(['Show sales for today','List overdue customers','Which reports should I email?',
  'List scheduled reports','Show stock reports for June','Show my sales reports for this week',
  'How do I delete sales?','What can you do with supplier accounts and tax?'])('leaves operational requests alone: %s',q=>{
  expect(directory.request(q)).toBeUndefined();
});
test('inventory discovery follows outlet report categories and the authorized list',()=>{
  const query=directory.request('Show inventory reports');
  const available=[{name:'missingBarcodes'},{name:'lowStock'}];
  expect(directory.filter({reports:available,actions:[]},query,reportCapabilities).reports).toEqual(available);
  expect(directory.filter({reports:[],actions:[]},query,reportCapabilities).reports).toEqual([]);
});
