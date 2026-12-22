import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import project from '../../../api/src/services/receipt-audit.js';
import {correctionLabels,mountReceiptAudit} from '../receipt-audit.mjs';

const user={access:{sales:{write:true}}};
const branch={time_zone:'Asia/Kolkata'};
const payment={id:'secret',actorId:'private',fingerprint:'private',actor:'Operator',reason:'<b>split</b>',
    at:new Date('2026-12-20T21:00:00Z'),before:[{method:'Cash',amount:10,token:'private'}],
    after:[{method:'Card',amount:8.375},{method:'Cash',amount:1.625}]};
const bill={at:new Date('2026-12-20T20:00:00Z'),reason:'Changed quantity',
    before:{sales_total:20,items:['private']},after:{sales_total:10}};
const sale={currencyCode:'KWD',currencyDigits:3,payment_corrections:[payment],paid_bill_corrections:[bill]};

test('receipt audit excludes internal records, unauthorized staff and unfinished corrections',()=>{
    assert.equal(project(sale,branch,{access:{sales:{read:true}}}),undefined);
    assert.equal(project({},branch,user),undefined);
    const pending=project({...sale,payment_correction_pending:{id:'secret'}},branch,user);
    assert.deepEqual(pending.entries.map(e=>e.kind),['bill']);
    const audit=project(sale,branch,user);
    assert.doesNotMatch(JSON.stringify(audit),/secret|private/);
    assert.deepEqual(audit.entries.map(e=>e.kind),['payment','bill']);
    assert.equal(audit.timeZone,branch.time_zone);
});

test('historical money, branch time, plain text and clearing across receipts',t=>{
    const dom=new JSDOM('<main><section></section></main>');
    const old=globalThis.document;
    globalThis.document=dom.window.document;
    t.after(()=>{dom.window.close();if(old)globalThis.document=old;else delete globalThis.document;});
    const render=mountReceiptAudit(document.querySelector('section'),{locale:'en-US',t:(_,text)=>text});
    render(project(sale,branch,user));
    const panel=document.querySelector('details');
    assert.equal(panel.open,false);
    assert.equal(panel.querySelectorAll('li').length,2);
    assert.match(panel.textContent,/8\.375/);
    assert.match(panel.textContent,/KWD/);
    assert.match(panel.textContent,/Dec 21, 2026/);
    assert.match(panel.textContent,/<b>split<\/b>/);
    assert.equal(panel.querySelector('b'),null);
    assert.equal(document.querySelector('section').textContent,'');
    panel.open=true;
    render(project({...sale,currencyCode:'JPY',currencyDigits:0,payment_corrections:[]},branch,user));
    assert.equal(panel.open,false);
    assert.match(panel.textContent,/JPY/);
    assert.doesNotMatch(panel.textContent,/20\.00|KWD|split/);
    render(project({payment_corrections:[payment]},branch,user));
    assert.match(panel.querySelector('small').textContent,/No currency/);
    render();
    assert.equal(panel.hidden,true);
    assert.equal(panel.textContent,'');
});

test('built-in labels translate but custom methods, reasons and object keys stay literal',()=>{
    const labels=correctionLabels((key,fallback)=>({lang_cash:'Bar',lang_card:'Karte',
        lang_pc_mixed_payment_missed:'Aufteilung vergessen'})[key]||fallback);
    assert.equal(labels.method('Cash'),'Bar');
    assert.equal(labels.method('Card'),'Karte');
    assert.equal(labels.reason('Mixed payment missed'),'Aufteilung vergessen');
    for(const literal of ['constructor','__proto__','toString','Local card','<u>review</u>']){
        assert.equal(labels.method(literal),literal);
        assert.equal(labels.reason(literal),literal);
    }
});

test('the drawer review instruction ships in each registered language',async()=>{
    const {readFile}=await import('node:fs/promises');
    const load=async path=>JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'));
    const catalog=await load('../../../api/src/catalogs/wording-core.json');
    const key='lang_pc_drawer_review';
    assert.ok(catalog.labels[key]);
    for(const locale of catalog.locales){
        const pack=await load('../../../languages/'+(locale==='en'?'_english':locale)+'.json');
        assert.ok(pack[key]?.trim(),locale);
        if(locale!=='en')assert.notEqual(pack[key],catalog.labels[key],locale);
    }
});
