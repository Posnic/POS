import test from 'node:test';
import assert from 'node:assert/strict';
import { checkout } from '../checkout.mjs';
import { create } from '../../static/script/js/modules/js/order-journal.js';

for (const scenario of ['unrelated refusal', 'timeout', 'server error', 'failed journal write', 'changed scope']) {
    test(scenario+' preserves the original pending sale until a matched refusal', async()=>{
        const records=new Map(), attempts=[];
        const scope={server:'local',branch:'shop',user:'cashier'};
        let interrupted=true;
        const journal=create({
            get length(){return records.size;},
            key:i=>[...records.keys()][i],
            getItem:key=>records.get(key),
            setItem(key,value){
                if(interrupted && scenario==='failed journal write' && JSON.parse(value).state==='rejected')
                    throw Error('Storage unavailable');
                records.set(key,value);
            },
            removeItem:key=>records.delete(key)
        },()=>scope);
        const client={
            local:{get:key=>key==='userid'?scope.user:scope.branch},
            post({data,idempotencyKey},ok,fail){
                attempts.push([data,idempotencyKey]);
                if(!interrupted && idempotencyKey==='new')return ok({type:'success',data:{_id:'receipt'}});
                const status=interrupted && scenario==='timeout'?408:interrupted && scenario==='server error'?503:422;
                if(interrupted && scenario==='changed scope')scope.user='other';
                fail({status,responseJSON:{type:'error',message:'Declined',data:{
                    submission_outcome:'not_saved',
                    request_id:interrupted && scenario==='unrelated refusal'?'other':idempotencyKey
                }}});
            }
        };
        const api=checkout(client,{...scope,journal});
        const draft={items:[]};
        await assert.rejects(api.pay(draft,40,'first'),{uncertain:true});
        if(scope.user==='other'){
            assert.deepEqual(journal.pending(),[]);
            scope.user='cashier';
        }
        assert.deepEqual(journal.pending().map(e=>e.id),['first']);
        interrupted=false;
        await assert.rejects(api.pay(draft,40,'first'),{uncertain:false});
        assert.deepEqual(attempts[1],attempts[0]);
        assert.deepEqual(journal.pending(),[]);
        await assert.rejects(api.pay(draft,40,'first'),/previous sale/);
        assert.equal(attempts.length,2);
        assert.equal((await api.pay(draft,40,'new'))._id,'receipt');
        assert.deepEqual(journal.pending(),[]);
    });
}
