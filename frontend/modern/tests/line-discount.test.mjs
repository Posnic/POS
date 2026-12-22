import test from 'node:test';
import assert from 'node:assert/strict';
import {lineFields,discountAmount,hasPercent,withoutPercent} from '../line-discount.mjs';

test('item and order discounts distinguish an empty value from zero and reject unsafe numbers',()=>{
    for (const text of ['','%','1%%','%10','10.001','-3','1e2','1,000','9'.repeat(400)]) {
        assert.equal(discountAmount(text,'en',2,true),null,text);
    }
    assert.equal(discountAmount('0','en',2,false),0);
    assert.equal(discountAmount('100.01%','en',2,true),null);
    assert.equal(discountAmount('100.01','en',2,false),100.01);
    assert.equal(discountAmount('10%','en',2,false),null);
    assert.equal(discountAmount('1.5','ja',0,false),null);
    assert.equal(discountAmount('1.5%','ja',0,true),1.5);
});

test('local decimal digits and percent suffixes share the same discount rules',()=>{
    for (const [locale,text] of [['de','12,5 % '],['ar','١٢٫٥٪\u061c'],['fa','۱۲٫۵٪'],['bn','১২.৫%'],['ja','12.5％']]) {
        assert.ok(hasPercent(text));
        assert.equal(discountAmount(text,locale,2,true),12.5);
        assert.equal(discountAmount(withoutPercent(text),locale,2,false),12.5);
    }
});

test('catalog fallback, explicit zero and a manual discount are separate choices',()=>{
    assert.deepEqual(lineFields(),{});
    for (const [amount,percent] of [[0,false],[4,false],[10,true]]) {
        assert.deepEqual(lineFields({amount,percent}),{
            sale_inline_discount_value:percent?0:amount,
            sale_inline_discount_pervalue:percent?amount:0
        });
    }
});
