import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountRefund} from '../refund.mjs';
import {checkout} from '../checkout.mjs';

test('return transport follows the session capability, active register and branch',async()=>{
    const session={branch:'shop',user:'cashier',register:{id:'till'}};
    assert.equal(checkout({},session).refundClient,undefined);
    const state={userid:'cashier',branch_id_set:'shop',cash_register_id:'till'};
    const requests=[];
    const client=checkout({local:{get:key=>state[key]},post(params,ok){
        requests.push([params.url,JSON.parse(params.data)]);
        ok(params.url.endsWith('return-points')?{completed:true}:{type:'success',data:{return_id:'R1'}});
    }},{...session,canReviewReturn:true}).refundClient;
    await client.review({id:'sale'});
    await client.record({id:'sale',confirm:'review'});
    await client.finishPoints({id:'sale',returnId:'R1',points:3});
    assert.deepEqual(requests,[
        ['sales/modern/return-review',{id:'sale',register_id:'till'}],
        ['sales/modern/return-record',{id:'sale',confirm:'review',register_id:'till'}],
        ['sales/modern/return-points',{id:'sale',returnId:'R1',points:3,register_id:'till'}],
    ]);
    state.branch_id_set='other';
    await assert.rejects(client.finishPoints({id:'sale'}),/changed/);
    await assert.rejects(client.record({id:'sale'}),/changed/);
    state.branch_id_set='shop';
    state.cash_register_id='new';
    await assert.rejects(client.review({id:'sale'}),/Register changed/);
    await assert.rejects(client.finishPoints({id:'sale'}),/Register changed/);
    assert.equal(requests.length,3);
});

test('exchange review preserves the current shift and cannot enter the sale journal',async()=>{
    const state={userid:'cashier',branch_id_set:'shop',cash_register_id:'till'};
    const draft={items:[{item_id:'roll',item_quantity:1}]};
    const selection={id:'sale',revision:'base',lines:[{key:'pastry',quantity:1}]};
    let saved=false,reply;
    const adapter=checkout({local:{get:key=>state[key]},post(params,ok){
        assert.equal(params.url,'sales/modern/total');
        assert.deepEqual(JSON.parse(params.data),{...draft,exchangeReturn:selection,register_id:'till'});
        ok(reply);
    }},{branch:'shop',user:'cashier',register:{id:'till'},canReviewReturn:true,
        previewRoute:'sales/modern/total',journal:{save(){saved=true;}}});
    reply={header:{salesTotalForDoc:60}};
    await assert.rejects(adapter.refundClient.previewExchange(selection,draft),/original receipt/);
    reply.exchangeReview={id:'other',price:60,revision:'reviewed'};
    await assert.rejects(adapter.refundClient.previewExchange(selection,draft),/original receipt/);
    reply.exchangeReview.id='sale';
    assert.equal(await adapter.refundClient.previewExchange(selection,draft),reply);
    await assert.rejects(adapter.pay({...draft,exchangeReturn:selection},60,'key'),/exchange review/);
    assert.equal(saved,false);
});

test('localized fractional quantities, safe item labels, back and double confirmation',async t=>{
    const dom=new JSDOM('<main dir="rtl"><div id="status"></div></main>');
    t.after(()=>dom.window.close());
    const {document,HTMLDialogElement}=dom.window;
    globalThis.document=document;
    t.after(()=>{delete globalThis.document;});
    HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    HTMLDialogElement.prototype.close=function(){this.open=false;};
    const root=document.querySelector('main');
    const get=s=>root.querySelector(s);
    const flush=()=>new Promise(resolve=>setImmediate(resolve));
    const line={key:'x',name:'<b>Test</b>',quantity:2,amount:40,unit:'kg'};
    const calls=[];
    let done;
    const client={
        review:async input=>{
            const bill={revision:'bill',history:[],lines:[line]};
            if(!input.lines)return bill;
            assert.deepEqual(input.lines,[{key:'x',quantity:0.5}]);
            return {...bill,amount:10,selected:[{...line,quantity:0.5,amount:10}],confirm:'checked'};
        },
        record:input=>new Promise(resolve=>{calls.push(input);done=resolve;})
    };
    const mounted=mountRefund(root,{client,t:(_,fallback)=>fallback,locale:'ar',money:String,
        on:(node,event,fn)=>node.addEventListener(event,fn),refresh(){}});
    mounted.offer({_id:'sale',sale_number:'S1'},get('#status'));
    get('.return-items').click();
    await flush();
    assert.equal(get('#refund-title bdi').dir,'ltr');
    assert.equal(get('#refund-title bdi').textContent,'#S1');
    assert.equal(get('#refund section b'),null);
    const enter=()=>get('#refund .primary').click();
    get('#refund input').value='٢٫١';
    enter();
    assert.match(get('#refund [role=alert]').textContent,/quantity/);
    get('#refund input').value='٠٫٥';
    enter();
    await flush();
    get('#refund footer button').click();
    assert.equal(get('#refund input').value,new Intl.NumberFormat('ar').format(0.5));
    enter();
    await flush();
    enter();enter();
    assert.equal(mounted.pending,true);
    assert.equal(calls.length,1);
    assert.equal(calls[0].confirm,'checked');
    done({return_id:'R1',return_amount:10,review_required:['stock']});
    await flush();
    assert.equal(mounted.pending,false);
    assert.match(get('#refund [role=alert]').textContent,/Do not refund again/);
    assert.equal(get('#refund .primary').hidden,true);
});

test('a lost points reply checks history without opening another partial refund',async t=>{
    const dom=new JSDOM('<main dir="rtl"><div id="status"></div></main>');
    t.after(()=>dom.window.close());
    const {document,HTMLDialogElement}=dom.window;
    globalThis.document=document;
    t.after(()=>{delete globalThis.document;});
    HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    HTMLDialogElement.prototype.close=function(){this.open=false;};
    const root=document.querySelector('main');
    const get=s=>root.querySelector(s);
    const flush=()=>new Promise(resolve=>setImmediate(resolve));
    let posts=0;
    const client={
        async review(){
            const history=[{reference:'R1',amount:35,points:3,restored:5}];
            return posts?{history,lines:[{quantity:1}]}:{history,unavailable:true,
                pointsRecovery:{returnId:'r',points:3,restored:5}};
        },
        async finishPoints(input){
            assert.equal(input.returnId,'r');
            posts++;
            throw Error('lost response');
        }
    };
    const mounted=mountRefund(root,{client,t:(_,fallback)=>fallback,locale:'ar',money:String,
        on:(node,event,fn)=>node.addEventListener(event,fn),refresh(){}});
    mounted.open({_id:'sale',sale_number:'S1'});
    await flush();
    const submit=get('#refund .primary');
    assert.equal(submit.textContent,'Finish points update');
    assert.equal(posts,0);
    submit.click();submit.click();
    await flush();
    assert.equal(submit.textContent,'Check points');
    submit.click();
    await flush();
    assert.equal(posts,1);
    assert.equal(submit.hidden,true);
    assert.equal(get('#refund input'),null);
    assert.match(get('#refund section').textContent,/Previous refunds/);
    assert.match(get('#refund section').textContent,/Points given back/);
});
