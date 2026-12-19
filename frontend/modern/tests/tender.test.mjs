import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateTender, tenderAmounts } from '../tender.mjs';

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
