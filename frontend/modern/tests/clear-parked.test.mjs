import test from 'node:test';
import assert from 'node:assert/strict';
import {checkout} from '../checkout.mjs';

const revision='a'.repeat(64);
function fixture(){
    const sent=[];
    const values={userid:'user',branch_id_set:'east'};
    const client={
        local:{get:key=>values[key]},
        get(params,done){
            assert.equal(params.url,'sales/modern/parked-review');
            done({branch:'east',count:25,revision});
        },
        post(params,done){
            sent.push([params.url,JSON.parse(params.data)]);
            done({data:{cleared:25}});
        }
    };
    return {values,sent,api:checkout(client,{user:'user',branch:'east',canHold:true})};
}

test('clear is scoped to the original signed-in cashier and branch',async()=>{
    for(const field of ['userid','branch_id_set']){
        const {api,values,sent}=fixture();
        const review=await api.reviewClear();
        values[field]='changed';
        await assert.rejects(api.clearParked(review.revision),/cashier or branch changed/);
        assert.deepEqual(sent,[]);
    }
});

test('review sends no write, and confirming sends no branch, sale identifiers or payment',async()=>{
    const {api,sent}=fixture();
    const review=await api.reviewClear();
    assert.equal(review.count,25);
    await assert.rejects(api.clearParked(''),/Review/);
    assert.equal(sent.length,0);
    assert.equal(await api.clearParked(review.revision),25);
    assert.deepEqual(sent,[['sales/parked/clear',{confirmed:true,revision}]]);
    assert.equal(checkout({},{}).clearParked,undefined);
});
