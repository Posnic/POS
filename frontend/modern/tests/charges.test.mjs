import test from 'node:test';
import assert from 'node:assert/strict';
import {chargeAmount} from '../charges.mjs';

test('charges accept localized decimals up to the supported currency precision',()=>{
    assert.equal(chargeAmount(' 12,50 ','de-DE'),12.5);
    assert.equal(chargeAmount('12.50','en'),12.5);
    assert.equal(chargeAmount('12.50','en',0),null);
    assert.equal(chargeAmount('12','en',0),12);
    assert.equal(chargeAmount('٤٫٥٠','ar'),4.5);
    assert.equal(chargeAmount('۴٫۵۰','fa'),4.5);
    assert.equal(chargeAmount('১২.৫০','bn'),12.5);
    for (const value of ['٤٫٥.١','٣٬٠٠٠','٣٫١١١','٤e٢','-٥','٠']) {
        assert.equal(chargeAmount(value,'ar',3),null);
    }
    for (const raw of ['-1','0','1e2','12.345','', '1,2,3','100 EUR'])
        assert.equal(chargeAmount(raw,'de-DE'),null);
});
