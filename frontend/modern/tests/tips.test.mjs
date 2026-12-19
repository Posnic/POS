import test from 'node:test';
import assert from 'node:assert/strict';
import {quotedDue,tipInput} from '../tips.mjs';
import {checkout} from '../checkout.mjs';

test('tip entry accepts cashier locale digits without treating grouping as a decimal',()=>{
    for (const locale of ['ar-EG','fa-IR','de-DE','en-IN','bn-BD']) {
        const input=tipInput(locale);
        assert.equal(input.parse(input.display(12.5)),12.5);
        assert.equal(input.parse('12.50'),12.5);
        for (const value of ['1,000.00','0','-8','12.345','1e3']) assert.equal(input.parse(value),null);
    }
    assert.equal(tipInput('ar-EG').parse('٥٫٢٥'),5.25);
    assert.equal(tipInput('ja-JP',0).parse('5.5'),null);
});

test('staff tip requires the matching quote and explicit collection choice',()=>{
    const header={salesTotalForDoc:40};
    const draft={tip_amount:5,tip_in_total:true};
    const tip={amount:5,collect:true,due:45};
    assert.equal(quotedDue({header},{}),40);
    assert.equal(quotedDue({header,tip},draft),45);
    assert.equal(quotedDue({header,tip:{...tip,collect:false,due:40}},{...draft,tip_in_total:false}),40);
    for (const incompatible of [undefined,{...tip,amount:3},{...tip,collect:false},{...tip,due:40},{...tip,due:NaN}])
        assert.throws(()=>quotedDue({header,tip:incompatible},draft),/staff tip/);
});

test('a collected tip can be the only cash due and never becomes product revenue',async()=>{
    let recorded, submitted;
    const client={local:{get:key=>key==='userid'?'user':'branch'},post(params,done){
        submitted=JSON.parse(params.data);
        done({data:{}});
    }};
    const api=checkout(client,{user:'user',branch:'branch',journal:{
        save(payload){ recorded=payload; return {state:'pending',payload}; },confirm(){}
    }});
    const draft={items:[],tip_amount:5,tip_in_total:true,zero_due_review:'review'};
    await api.pay(draft,5,'one-sale',[],undefined,0);
    assert.deepEqual(recorded,submitted);
    assert.deepEqual(submitted,{...draft,sales_total:0,multi_payment:{Cash:5},payment_mode:'Cash',idempotencyKey:'one-sale'});
});
