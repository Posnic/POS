const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');const {blockAt}=require('./helpers/source-lookup');
function setup(){
 const dom=new JSDOM(fs.readFileSync('frontend/modules/sales_read.html','utf8'),{runScripts:'outside-only'}),w=dom.window,$=w.$=w.jQuery=require('jquery')(w);
 const loads=[];
 w.PosnicPro={i18n:{t:(_k,v)=>v},local:{get:()=>''},listSort:{mount:()=>{}},sales:{loadHistory:p=>{loads.push(p);w.PosnicPro.sales.paintHistoryFilters();}}};
 w.eval(fs.readFileSync('frontend/static/script/js/core/list-filter.js','utf8'));
 const s=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
 for(const method of ['mountHistoryFilters','paintHistoryFilters']){const fn=blockAt(s,'    '+method+': function (');w.eval('PosnicPro.sales.'+method+' = '+fn.slice(fn.indexOf('function')));}
 w.PosnicPro.sales.mountHistoryFilters();return{dom,w,$,loads};
}
test('quick dates preserve search and other filters, reset pagination, and synchronize selection',()=>{
 const h=setup();try{const lf=h.w.PosnicPro.listFilter,st=lf.state('sales');st.search='S-123';st.extra={status:'Paid'};
 for(const preset of ['today','yesterday','lastweek','all']){
 h.$('#sales_quick_controls .lf-preset').val(preset).trigger('change');assert.equal(st.preset,preset);assert.equal(st.search,'S-123');assert.equal(st.extra.status,'Paid');assert.equal(h.loads.at(-1),1);
 }
 assert.equal(st.from,null);assert.equal(st.to,null);
 h.$('.lf-preset').val('month').trigger('change');assert.equal(st.preset,'month');
 }finally{h.dom.window.close();}
});
test('last week covers the previous Monday through Sunday across year boundaries',()=>{
 const h=setup();try{const lf=h.w.PosnicPro.listFilter;
 for(const now of ['2026-01-01T12:00:00','2025-12-29T12:00:00','2026-01-04T12:00:00']){
 const r=lf.range('lastweek',now);assert.equal(r.from.getFullYear(),2025);assert.equal(r.from.getMonth(),11);assert.equal(r.from.getDate(),22);assert.equal(r.to.getDate(),28);assert.equal(r.from.getHours(),0);assert.equal(r.to.getHours(),23);assert.equal(r.to.getMilliseconds(),999);
 }
 }finally{h.dom.window.close();}
});

test('sales calendar uses the same shop time as receipt dates even on a remote computer', () => {
 const h=setup();
 try {
  const {w,$}=h;
  for (const file of ['moment.js','moment-timezone-with-data.min.js']) {
   w.eval(fs.readFileSync('frontend/static/script/js/'+file,'utf8'));
  }
  w.moment.now=()=>Date.parse('2026-12-22T16:01:00Z');
  w.PosnicPro.timeZone=()=> 'Asia/Hong_Kong';
  const lf=w.PosnicPro.listFilter;
  const dates=()=>lf.legacyFilters('sales',{dateKey:'date'}).date;
  const choose=p=>$('#sales_quick_controls .lf-preset').val(p).trigger('change');
  choose('today');
  assert.equal(dates().$gte,'2026-12-22T16:00:00.000Z');
  assert.equal(dates().$lte,'2026-12-23T15:59:59.999Z');
  choose('yesterday');
  assert.equal(dates().$gte,'2026-12-21T16:00:00.000Z');
  assert.equal(dates().$lte,'2026-12-22T15:59:59.999Z');
  const st=lf.state('sales');
  Object.assign(st,{preset:'custom',from:new w.Date(2026,11,22,10,15),to:new w.Date(2026,11,22,12,29,59,999)});
  assert.equal(dates().$gte,'2026-12-22T02:15:00.000Z');
  assert.equal(dates().$lte,'2026-12-22T04:29:59.999Z');
  w.PosnicPro.timeZone=()=> 'America/New_York';
  w.moment.now=()=>Date.parse('2026-03-08T16:00:00Z');
  choose('today');
  assert.equal(dates().$gte,'2026-03-08T05:00:00.000Z');
  assert.equal(dates().$lte,'2026-03-09T03:59:59.999Z');
  choose('all');
  assert.equal(dates(),undefined);
 } finally {h.dom.window.close();}
});
