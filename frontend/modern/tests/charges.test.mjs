import test from 'node:test';
import assert from 'node:assert/strict';
import {chargeAmount} from '../charges.mjs';

test('charges accept localized decimals up to the supported currency precision',()=>{
    assert.equal(chargeAmount(' 12,50 ',','),12.5);
    assert.equal(chargeAmount('12.50','.'),12.5);
    assert.equal(chargeAmount('12.50','.',0),null);
    assert.equal(chargeAmount('12','.',0),12);
    for (const raw of ['-1','0','1e2','12.345','', '1,2,3','100 EUR'])
        assert.equal(chargeAmount(raw,','),null);
});
