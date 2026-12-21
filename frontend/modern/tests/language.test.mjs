import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { language, direction, checkoutText } from '../language.mjs';

const local = data => ({get:key=>data[key] ?? null});
const response = data => ({ok:true,json:async()=>data});

test('saved and legacy language beat a stale handoff without changing the device',()=>{
    assert.equal(language(local({language_code:'zh-cn',language_herf:'ta_dashboard.html'}),'en'),'zh-CN');
    assert.equal(language(local({language_herf:'ta_dashboard.html'}),'en'),'ta');
    assert.equal(language(local({language_code:'ar-12'}),'en-IN'),'en-IN');
    assert.equal(language(local({}),'../settings'),'en');
    for(const code of ['ar-EG','he','ur','fa','ckb','ps','dv','yi','ug','sd']) assert.equal(direction(code),'rtl');
    assert.equal(direction('ta-IN'),'ltr');
});

test('regional numbers can use a base pack, incomplete translations retain English', async()=>{
    const paths=[];
    const t=await checkoutText('ta-IN',local({}),'/',async path=>{
        paths.push(path);
        return response(paths.length===1?[{code:'ta'}]:{a:'வணக்கம்',b:' ',c:2});
    });
    assert.deepEqual(paths,['languages/index.json','languages/ta.json']);
    assert.equal(t('a','Hello'),'வணக்கம்');
    for(const key of ['b','c','d'])assert.equal(t(key,'Hello'),'Hello');
});

test('receipt dictionary keeps the shipped translation separate from a later profile',async()=>{
    const profile={schemaVersion:1,branchId:1,locale:'ar',values:{a:'New name',b:'Profile only'}};
    const settings={branch_id_set:'1',username:'cashier','posnic.wording.v1:/|1|cashier|ar':JSON.stringify(profile)};
    const t=await checkoutText('ar',local(settings),'/',async file=>response(
        file.endsWith('index.json')?[{code:'ar'}]:{a:'اسم',empty:' ',bad:3}));
    assert.equal(t('a','Name'),'New name');
    assert.equal(t('b','Default'),'Profile only');
    assert.deepEqual({...t.dictionary},{a:'اسم'});
    assert.equal(t.dictionary.toString,undefined);
    assert.ok(Object.isFrozen(t.dictionary));
});

test('only matching profile and branch wording takes precedence, including offline English',async()=>{
    const key='posnic.wording.v1:/|1|cashier|en';
    const profile={schemaVersion:1,branchId:1,locale:'en',values:{a:'Coffee & <tea>'}};
    const data={branch_id_set:'1',username:'cashier',[key]:JSON.stringify(profile)};
    let requests=0;
    const label=async overrides=>(await checkoutText('en',local({...data,...overrides}),'/',()=>requests++))('a','Hello');
    assert.equal(await label({}),profile.values.a);
    for(const overrides of [{username:'owner'},{branch_id_set:'2'},{[key]:'{'},
        {[key]:JSON.stringify({...profile,branchId:2})},{[key]:JSON.stringify({...profile,locale:'ta'})}])
        assert.equal(await label(overrides),'Hello');
    assert.equal(requests,0);
});

test('missing, offline and stalled local assets leave checkout usable',async()=>{
    for(const request of [async()=>({ok:false}),async()=>{throw Error('offline');},
        (_, {signal})=>new Promise((_,reject)=>signal.addEventListener('abort',reject))]){
        const t=await checkoutText('ar',local({}),'/',request,10);
        assert.equal(t('a','Hello'),'Hello');
    }
});

test('all local pack IDs survive Intl aliases and load their own checkout labels',async()=>{
    const folder = new URL('../../../languages/',import.meta.url);
    const choices = readdirSync(folder).filter(name=>/^[a-z]{2}(-[A-Z]{2})?\.json$/.test(name))
        .map(name=>({code:name.slice(0,-5)}));
    assert.ok(choices.some(item=>item.code==='tl'));
    for(const {code} of [...choices,{code:'fil-PH'}]) {
        const expected=code==='fil-PH'?'tl':code;
        const locale=language(local({language_code:code}),'en');
        assert.equal(locale,code);
        const dict=JSON.parse(readFileSync(new URL(expected+'.json',folder),'utf8'));
        const t=await checkoutText(locale,local({}),'/',async file=>{
            if(file==='languages/index.json')return response(choices);
            assert.equal(file,'languages/'+expected+'.json');
            return response(dict);
        });
        assert.equal(t('lang_new_sale','missing'),dict.lang_new_sale,code);
        for (const key of ['lang_open_cash_drawer','lang_desktop_cash_drawer','lang_modern_check_printer','lang_pdf_saved','lang_rd_print_dialog_closed','lang_print_route_pdf_file',
            'lang_parked_title',
            'lang_hold_clear_action',
            'lang_hold_clear_keep',
            'lang_hold_clear_count',
            'lang_hold_clear_title',
            'lang_hold_clear_effect',
            'lang_hold_clear_changed',
            'lang_hold_clear_hidden',
            'lang_hold_clear_unknown',
            'lang_hold_empty',
            'lang_hold_load_failed',
            'lang_hold_clear_check',
            'lang_hold_clearing',
            'lang_hold_latest',
            'lang_hold_choose',
            'lang_hold_reserve','lang_hold_saved','lang_hold_unpaid',
            'lang_hold_cancel_action',
            'lang_hold_cancelled',
            'lang_hold_keep',
            'lang_hold_parked_total',
            'lang_hold_release_changed',
            'lang_hold_release_check',
            'lang_hold_release_confirm',
            'lang_hold_release_help',
            'lang_hold_release_pending',
            'lang_hold_release_title',
            'lang_hold_cash_reserved','lang_modern_confirm_cash','lang_payment_unknown','lang_sale_total',
            'lang_resume_this_sale','lang_review_changes','lang_discard_edits','lang_back_title',
            'lang_modern_retry_sale','lang_modern_sale_unknown','lang_modern_no_collection',
            'lang_modern_balance_unknown','lang_modern_check_payment','lang_modern_balance_paid',
            'lang_modern_find_receipt','lang_modern_bill_total','lang_modern_confirm_payments','lang_modern_part_saved']) {
            assert.ok(dict[key]?.trim(),code+' '+key);
            assert.equal(t(key,'missing'),dict[key],code);
        }
    }
});

test('shortcut editor translations and prior till wording survive catalog generation',()=>{
    const json=file=>JSON.parse(readFileSync(new URL('../../../'+file,import.meta.url),'utf8'));
    const active=json('languages/_english.json');
    const legacy=json('api/src/catalogs/wording-legacy.json');
    const {labels}=json('api/src/catalogs/wording-core.json');
    assert.equal(labels.lang_print_this_device,active.lang_print_this_device || legacy.lang_print_this_device);
    for(const [key,value] of Object.entries(legacy)) assert.equal(labels[key],active[key] || value,key);
    const commands=Object.keys(active).filter(k=>k.startsWith('lang_modern_keys_'));
    assert.ok(commands.includes('lang_modern_keys_reserved') && commands.includes('lang_modern_keys_classic'));
    for(const code of ['ta','ar']){
        const pack=json('languages/'+code+'.json');
        for(const key of commands){
            assert.equal(labels[key],active[key]);
            assert.ok(pack[key]?.trim() && pack[key]!==active[key],code+' '+key);
        }
    }
});

test('Tamil and Arabic supply all active labels and preserve named amount and receipt fields',()=>{
    const pack=code=>JSON.parse(readFileSync(new URL('../../../languages/'+code+'.json',import.meta.url),'utf8'));
    const source=pack('_english');
    const fields=s=>(s.match(/\{[a-z_]+\}/gi)||[]).sort();
    for(const code of ['ta','ar']){
        const translated=pack(code);
        for(const [key,english] of Object.entries(source)){
            assert.ok(translated[key]?.trim(),code+' '+key);
            assert.deepEqual(fields(translated[key]),fields(english),code+' '+key);
        }
    }
});
