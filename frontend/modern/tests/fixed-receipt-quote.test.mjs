import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteDraft,quotePolicy} from '../receipt-quotes.mjs';

for(const source of ['custom','thirukkural']){
    for(const order of ['fixed','sequential','random']){
        test(source+' preserves '+order+' on reopen',()=>{
            const policy={source,order,showQr:source==='thirukkural',qrSizeMm:22,
                quotes:source==='custom'?['First','Second']:[]};
            if(order==='fixed')policy.selectedNumber=source==='custom'?2:51;
            const draft=quoteDraft(policy,value=>value);
            assert.deepEqual(quotePolicy(draft),policy);
            assert.equal(quotePolicy({...draft,order:'random'}).selectedNumber,undefined);
            assert.equal(quotePolicy({...draft,source:'none'}).selectedNumber,undefined);
        });
    }
}
