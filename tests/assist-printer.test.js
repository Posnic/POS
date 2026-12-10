const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const jquery = require('jquery');
const help = require('../api/src/services/ai-assist-printer-help');
function client(t) {
  const dom = new JSDOM('<main></main>', {runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window;
  w.$=jquery(w);
  w.PosnicPro={i18n:{t:(_,en)=>en},userACL:{branch:{write:true}}};
  w.eval(fs.readFileSync(path.resolve(__dirname,'../frontend/static/script/js/core/ai-assist-printer.js'),'utf8'));
  return w;
}
test('print failure is help; a real receipt or settings request keeps its own route',()=>{
  for (const q of ['print not working. what to do','printer offline','my receipt printed blank','test print']) assert.equal(help.identify(q),'receipt',q);
  assert.equal(help.identify('KOT printer stopped'),'kitchen');
  for(const q of ['Print last sale','Enable auto print','Do not print','How many sales today?']) assert.equal(help.identify(q),null,q);
});
test('desktop checks selected queue, USB, jobs and the actual OS default without printing',async t=>{
  const w=client(t);
  const api={platform:'win32',printer:{list:async()=>[{name:'Counter'},{name:'Kitchen'}],getDefault:async()=>({name:'Counter'}),
    getDocumentSettings:async()=>({sales:[{name:'default',pageSize:'80mm',copies:3},{name:'Missing'}]}),
    inspectQueue:async()=>({port:'USB004',present:true,waiting:2,blocked:1}),recoveryStatus:async()=>({jobs:[]})}};
  const result=await w.PosnicPro.assistPrinter.inspect(api,false);
  assert.match(result.notes.join(' '),/Missing.+No matching queue/);
  assert.match(result.notes.join(' '),/USB004/);
  assert.equal(result.samples.length,0);
  api.printer.inspectQueue=async()=>({present:true,waiting:0});
  const ready=await w.PosnicPro.assistPrinter.inspect(api,false);
  assert.equal(ready.samples[0].name,'Counter');assert.equal(ready.samples[0].copies,1);
  api.kot={getConfig:async()=>({printerNames:['Kitchen']}),getStatus:async()=>({isPolling:false})};
  const kot=await w.PosnicPro.assistPrinter.inspect(api,true);
  assert.match(kot.notes.join(' '),/Kitchen ticket polling is stopped/);
  assert.equal(kot.samples.length,0);
});
test('browser sample requires a click, authorization and physical confirmation',async t=>{
  const w=client(t), feed=w.$('main');
  let auth=0,prints=0;
  w.PosnicPro.printSettings={printSample:async t=>{assert.equal(t.copies,1);prints++;}};
  w.PosnicPro.assistPrinter.show(feed,{allow_sample:true,inspect_device:true},async()=>{auth++;},()=>true);
  assert.equal(prints,0);
  assert.equal(feed.find('a').attr('href'),'#/settings/printers');
  feed.find('button').filter((i,b)=>b.textContent==='Open test print dialog').trigger('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(auth,1);assert.equal(prints,1);assert.match(feed.text(),/readable slip/);
  feed.find('button').filter((i,b)=>b.textContent==='No paper').trigger('click');
  assert.match(feed.text(),/paused or offline/);
});
