import test from 'node:test';
import assert from 'node:assert/strict';
import {checkout} from '../checkout.mjs';
import {create} from '../../static/script/js/modules/js/order-journal.js';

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
    return {api,requests,respond,session,client};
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

for (const scenario of ['first','retry','wrong ID','wrong item','malformed','storage failed','legacy','server error']) {
    test('stock refusal reconciles only a new, matching and durable attempt · '+scenario,async()=>{
        const {api,respond,session,client}=setup();
        const data=new Map();
        const storage={
            getItem:key=>data.get(key)??null,
            setItem(key,value){
                if(scenario==='storage failed' && data.size)throw Error('Storage full');
                data.set(key,value);
            }
        };
        const open=()=>create(storage,()=>({...session,server:'test'}));
        session.journal=open();
        const scan=api.lookup('0123');
        respond(0,1);
        const [line]=await scan;
        const slow=api.products('Bread');
        const draft={items:[{item_id:'id',item_quantity:1}]};
        const pay=()=>api.pay(draft,9,'same-attempt');
        if(scenario==='retry'){
            client.post=(_,done,fail)=>fail({status:0});
            await assert.rejects(pay(),{uncertain:true});
            session.journal=open();
        }
        const outcome={
            code:'stock_shortage',submission_outcome:'attempt_refused',
            request_id:scenario==='wrong ID'?'other':'same-attempt',
            shortages:[{item_id:scenario==='wrong item'?'other':'id',available:scenario==='malformed'?null:0}]
        };
        client.post=(_,done,fail)=>fail({status:scenario==='server error'?503:400,
            responseJSON:{type:'error',data:scenario==='legacy'?[{item_id:'id',item_quantity:0}]:outcome}});
        await assert.rejects(pay(),{uncertain:scenario!=='first'});
        assert.equal(JSON.parse([...data.values()][0]).state,scenario==='first'?'rejected':'pending');
        assert.equal(line.available,scenario==='first'?0:1);
        respond(1,9);
        await slow;
        if(scenario==='first')assert.equal(line.available,0);
    });
}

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
