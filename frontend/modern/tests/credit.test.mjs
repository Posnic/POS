import test from 'node:test';
import assert from 'node:assert/strict';
import {checkout} from '../checkout.mjs';

for (const [cash, wallet] of [[0,0],[20,0],[5,15],[0,15]]) {
    test('credit journal retains '+cash+' cash and '+wallet+' wallet',async()=>{
        let submitted, recorded;
        const client={local:{get:key=>key==='userid'?'user':'branch'},post(params,done){
            submitted=JSON.parse(params.data);
            done({data:{_id:'sale'}});
        }};
        const api=checkout(client,{user:'user',branch:'branch',journal:{
            save(payload){ recorded=payload; return {state:'pending',payload}; },confirm(){}
        }});
        const paid=cash+wallet;
        const draft={items:[],customer_id:'account'};
        const funds=wallet?{amount:wallet,remaining:40-wallet,available:wallet}:undefined;
        await api.pay(draft,40,'one-sale',[],undefined,40,funds,{cash,paid,due:40-paid});
        assert.deepEqual(recorded,submitted);
        assert.equal(submitted.unpaid,paid===0);
        assert.equal(submitted.credit_due,40-paid);
        assert.equal(submitted.partial_balance,paid);
        assert.equal(submitted.payment_mode,cash?'Cash':wallet?'Wallet':'');
        assert.deepEqual(submitted.multi_payment,cash?{Cash:cash}:{});
        assert.equal(submitted.wallet_amount,wallet||undefined);
        assert.equal(submitted.idempotencyKey,'one-sale');
        assert.equal(draft.partial_check,undefined);
    });
}
