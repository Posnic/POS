import test from 'node:test';
import assert from 'node:assert/strict';
import {checkout} from '../checkout.mjs';

function fixture(enabled=true){
    const values={userid:'cashier',branch_id_set:'shop',cash_register_id:'session'};
    const requests=[], journal=[];
    const client={
        local:{get:key=>values[key]},
        post({url,data},done){
            requests.push([url,JSON.parse(data)]);
            done({type:'success',data:{_id:'sale'}});
        }
    };
    const api=checkout(client,{
        user:'cashier',branch:'shop',canHold:true,canResume:true,previewRoute:'price',
        register:enabled?{id:'session',name:'Till'}:undefined,
        journal:{save(payload){journal.push(payload);return {state:'pending',payload};},confirm(){}}
    });
    return {api,values,requests,journal};
}

test('the original register travels with the review and every saved payment attempt',async()=>{
    const {api,requests,journal}=fixture();
    const draft={items:[{item_id:'item',item_quantity:1}],register_id:'obsolete'};
    await api.preview(draft);
    await api.hold(draft,40,'hold',[]);
    await api.reviewHold('sale');
    await api.settleHold({id:'sale',revision:'original',total:40,items:draft.items},'settle');
    await api.pay(draft,40,'cash');
    assert.equal(journal.length,3);
    assert.equal(requests.length,5);
    for(const payload of [...journal,...requests.map(row=>row[1])])
        assert.equal(payload.register_id,'session');
    assert.equal(draft.register_id,'obsolete');
});

test('a changed local session stops a new request before persistence',async()=>{
    const {api,values,requests,journal}=fixture();
    values.cash_register_id='different';
    await assert.rejects(api.pay({items:[]},40,'cash'),/Register changed/);
    assert.equal(journal.length,0);
    assert.equal(requests.length,0);
});

test('a cached drawer does not attach to a sale when the branch disabled registers',async()=>{
    const {api,journal}=fixture(false);
    await api.pay({items:[]},40,'cash');
    assert.equal(Object.hasOwn(journal[0],'register_id'),false);
});

test('manual drawer refresh checks the user, grant, branch and register without a sale',async()=>{
    const session={user:'a',branch:'b',register:{id:'shift'},canOpenDrawer:true};
    const local={get:key=>({userid:'a',branch_id_set:'b',cash_register_id:'shift'})[key]};
    for(const change of [{},{user:'x'},{branch:'y'},{register:undefined},{canOpenDrawer:false}]){
        const api=checkout({local,get({url,data},done){
            assert.equal(url,'sales/modern/context');
            assert.deepEqual(data,{register_id:'shift'});
            done({...session,...change});
        }},session);
        assert.equal(await api.authorizeDrawer(),Object.keys(change).length===0);
    }
    assert.equal(checkout({local},{...session,canOpenDrawer:false}).authorizeDrawer,undefined);
});
