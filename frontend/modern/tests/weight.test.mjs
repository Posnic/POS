import test from 'node:test';
import assert from 'node:assert/strict';
import {counterScale} from '../counter-scale.mjs';
import {quantityValue,toQuantity} from '../weight.mjs';
import {canSell} from '../units.mjs';

test('weighing supports native digits and exact conversions without rounding stock',()=>{
    for(const [value,language] of [['௦.௩௦௫','ta'],['٠٫٣٠٥','en'],['0,305','de'],['０.３０５','ja']]){
        const weight=quantityValue(value,language);
        assert.equal(toQuantity(weight,'KG'),.305);
        assert.equal(toQuantity(weight,'grams'),305);
    }
    assert.equal(toQuantity(2,'tonnes'),.002);
    assert.throws(()=>toQuantity(.5,'tonne'));
    assert.throws(()=>toQuantity(.5,'kg',true));
    assert.throws(()=>toQuantity(.5,'packet'));
    for (const invalid of [0,-1,NaN,Infinity,100001,.0001,.3051]) assert.throws(()=>toQuantity(invalid,'kg'));
    assert.ok(canSell({weighed:true},.305));
    assert.equal(canSell({weighed:true},0),false);
    assert.equal(canSell({},.305),false);
});

test('scale requires explicit opt-in and only active, recent, stable samples survive',()=>{
    let receive,stops=0;
    const hardware={onUsbData(fn){receive=fn;return ()=>stops++;}};
    for(const value of [undefined,null,false,1,'true'])assert.equal(counterScale(value,hardware),undefined);
    assert.equal(counterScale(true,{}),undefined);
    const samples=[];
    const original=Date.now;
    let now=10000;
    Date.now=()=>now;
    try{
        const stop=counterScale(true,hardware).startMonitoring((kg,ttl)=>samples.push([kg,ttl]));
        function send(at,overrides={}){
            receive({timestamp:new Date(at).toISOString(),weight:.305,stable:true,isValid:true,...overrides});
        }
        send(9999);
        now=10100;
        send(10000);
        send(10000);
        assert.deepEqual(samples,[[.305,2400]]);
        for(const invalid of [{isValid:false},{stable:false},{weight:NaN},{weight:-1},
            {weight:0},{weight:'1'},{timestamp:null},{timestamp:new Date(90000).toISOString()}]){
            send(++now,invalid);
            assert.equal(samples.at(-1)[0],null);
        }
        now=15000;
        send(12000);
        assert.equal(samples.at(-1)[0],null);
        send(15000);
        assert.deepEqual(samples.at(-1),[.305,2500]);
        stop();stop();
        send(++now,{weight:.4});
        assert.deepEqual(samples.at(-1),[.305,2500]);
        assert.equal(stops,1);
    }finally{Date.now=original;}
});
