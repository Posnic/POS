import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { emptyRegister } from '../classic-handoff.mjs';
import runtime from '../../../api/src/utils/runtime-info.js';

test('the review is opt-in, local, branch designated and never advertised to production', () => {
    const branch = 'a'.repeat(24);
    const env = { NODE_ENV:'development', POSNIC_MODERN_REVIEW_BRANCH:branch };
    for (const changes of [{NODE_ENV:'production'}, {NODE_ENV:undefined}, {POSNIC_CLOUD:'1'},
        {POSNIC_KEY:'cloud'}, {POSNIC_MODERN_REVIEW_BRANCH:''}, {POSNIC_MODERN_REVIEW_BRANCH:'*'}])
        assert.equal(runtime.modernSaleReview({...env,...changes}), false);
    assert.equal(runtime.modernSaleReview(env), true);
    const info = runtime.buildRuntimeInfo(env);
    assert.equal(info.features.modernSaleReview, true);
    assert.equal(JSON.stringify(info).includes(branch),false);
});

test('Classic must be empty with unchanged default customer and no unresolved submission', () => {
    const ids = ['sales_new_item_name','sales_coupon_code','sales_description','payment_description',
        'discount_description','sale_tip_input', ...['id','name','address','phone','email','gst_number']
            .map(key => 'sales_new_customer_' + key)];
    const doc = new JSDOM(ids.map(id => '<input id="' + id + '">').join('') +
        '<a id="extraDisc">0.00</a><div id="sales_new_items_tbody"></div>').window.document;
    const original = { customer_name:'Walk-in', customer_id:'default' };
    const sale = { SaleAction:'add', saleProcess:null, defaultCustomer:true, addSalesLineTable:[],
        returnSalesLineTable:[], SaleTableLineItems:[], submissionJournal:() => ({pending:() => []}) };
    const client = { sales:sale, local:{ get:() => JSON.stringify(original) } };
    for (const [key,value] of Object.entries(original)) doc.getElementById('sales_new_' + key).value = value;
    assert.equal(emptyRegister(client,doc),true);
    for (const id of ids) {
        const field = doc.getElementById(id);
        const saved = field.value;
        field.value = '1';
        assert.equal(emptyRegister(client,doc),false,id);
        field.value = saved;
    }
    for (const change of [{submissionInProgress:true},{_loadingPaymentMethods:true},{_orderRequestId:'pending'},
        {saleProcess:'KOT'},{editSaleAction:true},{salesExchange:true},{defaultCustomer:false},
        {SaleTableLineItems:[{}]},{submissionJournal:() => ({pending:() => [{}]})}])
        assert.equal(emptyRegister({...client,sales:{...sale,...change}},doc),false);
    const entry={payload:{exchangeReturn:{id:'bill'},register_id:'drawer'}};
    const session={canExchange:true,register:{id:'drawer'}};
    let entries=[entry];
    sale.submissionJournal=()=>({pending:()=>entries});
    assert.equal(emptyRegister(client,doc),false);
    assert.equal(emptyRegister(client,doc,session),true);
    assert.equal(emptyRegister(client,doc,{...session,canExchange:false}),false);
    assert.equal(emptyRegister(client,doc,{...session,register:{id:'other'}}),false);
    sale.submissionInProgress=true;
    assert.equal(emptyRegister(client,doc,session),false);
    sale.submissionInProgress=false;
    for(const pending of [[entry,entry],[{}],[{payload:{register_id:'drawer'}}]]){
        entries=pending;
        assert.equal(emptyRegister(client,doc,session),false);
    }
    entries=[entry];
    doc.getElementById('extraDisc').textContent = '5';
    assert.equal(emptyRegister(client,doc,session),false);
    assert.equal(emptyRegister(client,doc),false);
});
