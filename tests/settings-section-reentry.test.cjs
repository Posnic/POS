'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
test('repeated active Settings route preserves controls while returning refreshes them',()=>{
 const dom=new JSDOM('<section id="settings"><a id="v-pills-integrations-tab"></a><div id="v-pills-integrations" class="tab-pane"><input value="unsaved"></div><a id="v-pills-general-tab"></a><div id="v-pills-general" class="tab-pane"></div></section>',{runScripts:'outside-only'}),w=dom.window,$=require('jquery')(w);let visible=true,loads=0;
 $.expr.pseudos.visible=()=>visible;w.$=$;w.hasher={setHash(){}};w.PosnicPro={settings:{showDataTablePage(){visible=true;},restoreCoreTab(){}}};
 const source=fs.readFileSync('frontend/static/script/js/modules/js/settings.js','utf8').replace(/\r\n/g,'\n'),start=source.indexOf('    openSection: function'),end=source.indexOf('    /*\n     * The branch',start);
 w.eval('PosnicPro.settings.openSection=('+source.slice(start,end).trim().replace(/^openSection: /,'').replace(/,$/,'')+');');
 $('#v-pills-integrations-tab')[0].onclick=()=>{loads++;$('.active').removeClass('active');};
 try{w.PosnicPro.settings.openSection('integrations');assert.equal(loads,1);$('input').val('edited');w.PosnicPro.settings.openSection('integrations');assert.equal(loads,1);assert.equal($('input').val(),'edited');
 visible=false;w.PosnicPro.settings.openSection('integrations');assert.equal(loads,2);
 $('#v-pills-integrations').removeClass('active');w.PosnicPro.settings.openSection('integrations');assert.equal(loads,3);
 }finally{w.close();}
});
