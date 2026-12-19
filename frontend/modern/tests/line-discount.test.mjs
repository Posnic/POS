import test from 'node:test';
import assert from 'node:assert/strict';
import {lineFields} from '../line-discount.mjs';

test('catalog fallback, explicit zero and a manual discount are separate choices',()=>{
    assert.deepEqual(lineFields(),{});
    for (const [amount,percent] of [[0,false],[4,false],[10,true]]) {
        assert.deepEqual(lineFields({amount,percent}),{
            sale_inline_discount_value:percent?0:amount,
            sale_inline_discount_pervalue:percent?amount:0
        });
    }
});
