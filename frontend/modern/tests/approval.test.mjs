import test from 'node:test';
import assert from 'node:assert/strict';
import {checkout} from '../checkout.mjs';

test('approval is sent only with the sale and never added to the pending journal',async()=>{
    let journaled;
    const requests = [];
    const client = {
        local:{get:key=>key==='userid'?'user':'branch'},
        post(params,done) {
            requests.push(params);
            done({data:{approval_token:'fixture'}});
        }
    };
    const api = checkout(client,{user:'user',branch:'branch',journal:{
        save(payload) {
            journaled=payload;
            return {state:'pending',payload};
        },
        confirm(){}
    }});
    const approval = await api.authorizeDiscount('card','synthetic');
    const draft={items:[],extra_discount:10,discount_description:'Box damage'};
    await api.pay(draft,70,'sale-key',[],approval);
    assert.equal(requests[0].url,'authorizations/verify-card');
    assert.deepEqual(JSON.parse(requests[0].data),{action:'discount_apply',card_uid:'synthetic',sale_id:null});
    assert.deepEqual(JSON.parse(requests[1].data),{...journaled,approval_token:'fixture'});
    assert.deepEqual(journaled,{...draft,modern_stock_review:true,sales_total:70,payment_mode:'Cash',multi_payment:{Cash:70},idempotencyKey:'sale-key'});
});

test('a branch change invalidates an outstanding manager response',async()=>{
    let branch='branch', reply;
    const api = checkout({
        local:{get:key=>key==='userid'?'user':branch},
        post(params,done){reply=done;}
    },{user:'user',branch});
    const approval = api.authorizeDiscount('pin','fixture');
    branch='another';
    reply({data:{approval_token:'fixture'}});
    await assert.rejects(approval,/branch changed/);
});
