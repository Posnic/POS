import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { allocateTender, tenderAmounts, saleConfirmation, tenderLabel } from '../tender.mjs';

test('cash change uses integer minor units, including the one-cent short boundary',()=>{
    const amounts=tenderAmounts('en-IN',2);
    assert.equal(amounts.change('200',120),80);
    assert.equal(amounts.change('119.99',120),-.01);
    assert.equal(amounts.change('120.00',120),0);
    assert.equal(amounts.change('0.30',.1+.2),0);
    assert.equal(amounts.change('0.31',.30),.01);
    for(const value of ['','  ','-1','+1','10.','1e2','0.001','1,000','1 000','9007199254740992'])
        assert.equal(amounts.change(value,40),null);
});

test('exact cash round trips in local digits without grouping',()=>{
    for(const [locale,precision,raw,due,change] of [
        ['ar-KW',3,'١٢٠٫٠٠١',120,.001],['ja-JP',0,'200',120,80],
        ['de-DE',2,'120,05',120,.05],['bn-BD',2,'১২৩.৪৫',120,3.45]
    ]){
        const amounts=tenderAmounts(locale,precision);
        assert.equal(amounts.change(raw,due),change);
        assert.equal(amounts.change(amounts.format(123456),123456),0);
    }
    assert.equal(tenderAmounts('ja-JP',0).parse('120.0'),null);
    assert.equal(tenderAmounts('de-DE',2).parse('1,2.3'),null);
});

test('manual amounts leave only the unallocated amount for cash',()=>{
    const amounts=tenderAmounts('de-DE',2);
    const allocate=(card,voucher='')=>allocateTender([['Card',card],['Shop voucher',voucher]],120,amounts,100);
    assert.deepEqual(allocate('70'),{cash:50,allocation:{Cash:50,Card:70}});
    assert.deepEqual(allocate('70,01','49,99'),{cash:0,allocation:{Card:70.01,'Shop voucher':49.99}});
    assert.deepEqual(allocate('70','50,01'),{excess:.01});
    assert.deepEqual(allocate('0'),{empty:true});
    assert.deepEqual(allocate('-1'),{invalid:'Card'});
    assert.deepEqual(allocate('120,001'),{invalid:'Card'});
});

test('checkout outcomes use the active language and preserve shop payment names',()=>{
    const root=new URL('../../../languages/',import.meta.url);
    const files=readdirSync(root).filter(file=>/^(?:_english|[a-z]{2}(?:-[A-Z]{2})?)[.]json$/.test(file));
    assert.ok(files.length>=58);
    for(const file of files) {
        const pack=JSON.parse(readFileSync(new URL(file,root),'utf8'));
        const t=key=>{
            assert.ok(pack[key]?.trim(),file+' '+key);
            return pack[key];
        };
        t('lang_register_sale_review');
        const summary=data=>saleConfirmation(t,String,data);
        const allocation=Object.freeze({Cash:15,Card:10,'Shop voucher':5});
        const split=summary({total:40,allocation,wallet:{amount:10},change:2});
        for(const part of [pack.lang_modern_recorded,pack.lang_cash+' 15',pack.lang_card+' 10',
            'Shop voucher 5',pack.lang_captain_change_to_return+' 2',pack.lang_sale_total+' 40'])
            assert.ok(split.includes(part),file+' '+part);
        assert.equal(tenderLabel(t,'constructor'),'constructor');
        assert.ok(summary({total:0}).includes(pack.lang_modern_no_payment_due));
        const credit=summary({total:40,credit:{paid:10,due:30}});
        assert.ok(credit.includes(pack.lang_balance_due_2+' 30'));
        assert.ok(credit.includes(pack.lang_paid+' 10'));
    }
});
