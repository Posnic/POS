import assert from 'node:assert/strict';
import test from 'node:test';
import { checkout } from '../checkout.mjs';

for (const allocation of [undefined, {Card:28}, {Cash:9.75,Card:18.25}]) {
    test('balance journal keeps the exact collection '+JSON.stringify(allocation || {Cash:28}),async()=>{
        const sent=[],saved=[];
        const session={branch:'shop',user:'cashier',canCollect:true,register:{id:'shift'},journal:{
            save(payload){saved.push(payload);return {state:'pending',payload};},
            confirm(){},reject(){return false;}
        }};
        const client={
            local:{get:key=>({branch_id_set:'shop',userid:'cashier',cash_register_id:'shift'})[key]},
            post(params,ok,fail){
                sent.push(params);
                if(sent.length===1)return fail({status:503});
                ok({type:'success',data:{_id:'sale'}});
            }
        };
        const api=checkout(client,session);
        const review={id:'sale',number:'B-5',due:28,paid:12,total:40,revision:'snapshot',manualRevision:'manual:snapshot'};
        await assert.rejects(api.settleBalance(review,'attempt',allocation),{uncertain:true});
        assert.deepEqual(await api.settleBalance(review,'attempt',allocation),{_id:'sale'});
        assert.deepEqual(sent[1],sent[0]);
        assert.equal(sent[0].url,'sales/modern/balance-settle');
        assert.equal(sent[0].idempotencyKey,'attempt');
        assert.deepEqual(JSON.parse(sent[0].data),saved[0]);
        assert.deepEqual(saved[0],{
            settle_balance:'sale',sale_number:'B-5',sales_total:28,idempotencyKey:'attempt',register_id:'shift',
            revision:allocation?'manual:snapshot':'snapshot',...(allocation?{multi_payment:allocation}:{})
        });
    });
}

test('a cashier without collection access has no balance commands',()=>{
    const api=checkout({}, {branch:'shop',user:'cashier',canCollect:false});
    assert.equal(api.reviewBalance,undefined);
    assert.equal(api.settleBalance,undefined);
});

test('a partial collection journals only the received amount and requires an installment review',async()=>{
    const attempts=[];
    const api=checkout({local:{get:key=>key==='userid'?'cashier':'shop'},
        post(params,ok){attempts.push(JSON.parse(params.data));ok({type:'success',data:{_id:'receipt'}});}
    },{user:'cashier',branch:'shop',canCollect:true,journal:{
        save(payload){return {state:'pending',payload};},confirm(){}
    }});
    const info={id:'receipt',number:'R-4',revision:'snapshot',due:28};
    assert.throws(()=>api.settleBalance(info,'partial',undefined,10.1),/Review/);
    assert.equal(attempts.length,0);
    const multi_payment={Cash:3.85,Card:6.25};
    await api.settleBalance({...info,partialRevision:'part:snapshot'},'partial',multi_payment,10.1);
    assert.deepEqual(attempts,[{settle_balance:'receipt',sale_number:'R-4',revision:'part:snapshot',
        sales_total:10.1,multi_payment,idempotencyKey:'partial'}]);
});

test('receipt lookup is independent of collection rights and discards a response after a shift change',async()=>{
    let shift='shift';
    const session={branch:'shop',user:'cashier',canCollect:false,register:{id:shift}};
    const client={
        local:{get:key=>({branch_id_set:'shop',userid:'cashier',cash_register_id:shift})[key]},
        post(params,ok){
            assert.equal(params.url,'sales/modern/receipt-lookup');
            assert.deepEqual(JSON.parse(params.data),{number:'B-5',register_id:'shift'});
            shift='other';
            ok({receiptId:'id'});
        }
    };
    assert.equal(checkout(client,{...session,canCollect:true}).findReceipt,undefined);
    const api=checkout(client,{...session,canPreviewReceipt:true});
    assert.equal(api.settleBalance,undefined);
    await assert.rejects(api.findReceipt('B-5'),/Register changed/);
});

test('receipt browsing stays on the current branch and rejects late or legacy responses',async()=>{
    let branch='shop',response={list:[],current_page:2,total:10,total_pages:2};
    const session={branch,user:'cashier',canPreviewReceipt:true};
    const client={
        local:{get:key=>({branch_id_set:branch,userid:'cashier'})[key]},
        get(params,ok){
            assert.equal(params.url,'sales');
            assert.deepEqual(params.data,{branch:'shop',receipt_picker:'true',include_summary:'true',
                page:2,limit:10,sort:'date_desc',sales_id:'B-1',customer_name:'Asha',business_day:'2026-01-02'});
            ok({data:response});
        }
    };
    assert.equal(checkout(client,{...session,canPreviewReceipt:false}).browseReceipts,undefined);
    const input={page:2,number:'B-1',customer:'Asha',day:'2026-01-02',sort:'date_desc'};
    const api=checkout(client,session);
    await assert.rejects(api.browseReceipts(input));
    response={...response,receiptZone:'Asia/Kolkata'};
    assert.equal(await api.browseReceipts(input),response);
    const pending=api.browseReceipts(input);
    branch='other';
    await assert.rejects(pending,/branch changed/);
});

test('locked receipt shortcut is scoped to the same active drawer when its read finishes', async()=>{
    const session={branch:'shop',user:'cashier',canPreviewReceipt:true,register:{id:'one'},canCheckDrawer:true};
    const local={branch_id_set:'shop',userid:'cashier',cash_register_id:'one'};
    const client={local:{get:key=>local[key]},get(params,ok){
        assert.equal(params.url,'sales/modern/locked-receipt');
        assert.deepEqual(params.data,{register_id:'one'});
        ok({blocked:true});
    }};
    for(const disabled of [{register:null},{canPreviewReceipt:false},{canCheckDrawer:false}])
        assert.equal(checkout(client,{...session,...disabled}).lockedReceipt,undefined);
    const api=checkout(client,session);
    assert.deepEqual(await api.lockedReceipt(),{blocked:true});
    const pending=api.lockedReceipt();
    local.cash_register_id='two';
    await assert.rejects(pending,/Register changed/);
});
