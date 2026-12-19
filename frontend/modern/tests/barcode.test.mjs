import test from 'node:test';
import assert from 'node:assert/strict';
import {checkout} from '../checkout.mjs';

function setup() {
    const requests = [];
    const session = {branch:'food',user:'cashier',image:x=>x,
        journal:{save:payload=>({state:'pending',payload}),confirm(){}}};
    const client = {local:{get:k=>k==='userid'?session.user:session.branch},
        get(params,resolve) { requests.push({params,resolve}); },
        post(params,resolve) { resolve({type:'success'}); }};
    const api = checkout(client,session);
    function respond(index,stock,fields={}) {
        requests[index].resolve({suggestions:[{
            item_id:'id',item_name:'Bread',selling_price:9,track_inventory:true,
            available_quantity:stock,...fields
        }]});
    }
    return {api,requests,respond,session};
}

test('barcode requests retain punctuation, leading zeroes and exact matching without the normal shelf limit',async()=>{
    const {api,requests,respond} = setup();
    const result = api.lookup('00&A+B');
    assert.deepEqual(requests[0].params.data,{query:'00&A+B',type:'barcode'});
    respond(0,1,{sales_search_display_fields:['sku']});
    assert.deepEqual((await result)[0].fields,['sku']);
});

test('older suggestions cannot replace a newer stock snapshot or restore a paid unit', async()=>{
    const {api,respond} = setup();
    const old = api.products('Br'), scan = api.lookup('0000007');
    respond(1,1);
    const [line] = await scan;
    respond(0,99);
    const [tile] = await old;
    assert.equal(tile.available,1);
    const delayed = api.products('Bread');
    await api.pay({items:[{item_id:'id',item_quantity:1}]},9,'fixture');
    respond(2,10);
    await delayed;
    assert.equal(line.available,0);
    assert.equal(tile.available,0);
});

test('untracked goods and explicitly allowed negative stock have no local quantity ceiling',async()=>{
    for (const fields of [{track_inventory:false},{negative_stock:true}]) {
        const {api,respond} = setup();
        const scan = api.lookup('0000001');
        respond(0,0,fields);
        assert.equal((await scan)[0].available,Infinity);
    }
});

test('discard a barcode response from the previous branch',async()=>{
    const {api,session,respond} = setup();
    const scan = api.lookup('0000001');
    session.branch = 'other';
    respond(0,1);
    await assert.rejects(scan,/branch changed/);
});
