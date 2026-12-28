'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

test('Every till language shows the scoped discount ceiling once, with local precision and direction',async()=>{
    const {discountGuidance}=await import('../frontend/modern/line-discount.mjs');
    const root=path.join(__dirname,'../languages');
    const packs=fs.readdirSync(root).filter(name=>/^(?:_english|[a-z]{2}(?:-[A-Z]{2})?)\.json$/.test(name));
    assert.ok(packs.length>50);
    for(const name of packs){
        const locale=name==='_english.json'?'en':name.slice(0,-5);
        const pack=JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
        const t=key=>{assert.ok(pack[key],locale+' '+key);return pack[key];};
        const cap=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:4}).format(.125);
        const message=discountGuidance({cap:12.5,needsApproval:true},locale,t);
        assert.ok(message.includes('\u2068'+cap+'\u2069'),locale);
        assert.ok(message.endsWith(pack.lang_needs_manager_approval),locale);
        assert.doesNotMatch(message.replace(cap,''),/[%٪％]/,locale);
    }
});

test('No invented cap or approval when the service has no ceiling',async()=>{
    const {discountGuidance}=await import('../frontend/modern/line-discount.mjs');
    const t=(_,label)=>label;
    for(const rule of [undefined,{}, {cap:0},{cap:100}])assert.equal(discountGuidance(rule,'en',t),'');
    assert.equal(discountGuidance({cap:0,needsApproval:true},'en',t),'Needs manager approval');
    assert.doesNotMatch(discountGuidance({cap:10,needsApproval:false},'en',t),/approval/i);
});
