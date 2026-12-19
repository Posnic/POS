import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {decimalValue,toQuantity} from '../weight.mjs';
import {canSell} from '../units.mjs';

test('kg to selling unit conversions never silently round away a portion',()=>{
    assert.equal(toQuantity(.305,'KG'),.305);
    assert.equal(toQuantity(.305,'grams'),305);
    assert.equal(toQuantity(2,'tonnes'),.002);
    assert.throws(()=>toQuantity(.5,'tonne'));
    assert.throws(()=>toQuantity(.5,'kg',true));
    assert.throws(()=>toQuantity(.5,'packet'));
    for (const invalid of [0,-1,NaN,Infinity,100001,.0001,.3051]) assert.throws(()=>toQuantity(invalid,'kg'));
    assert.ok(canSell({weighed:true},.305));
    assert.equal(canSell({weighed:true},0),false);
    assert.equal(canSell({},.305),false);
});

test('Arabic keyboards work with Arabic, Persian and Latin locale numeral defaults',()=>{
    for(const locale of ['ar','ar-EG','ar-u-nu-latn','fa','fa-u-nu-latn','ur-PK']){
        for(const input of ['٠٫٣٠٥','۰٫۳۰۵','0.305','٠.٣٠٥','0٫305'])
            assert.equal(decimalValue(input,locale,3),0.305,locale+' '+input);
        for(const input of ['٠٫٣٠٥١','٠٫٣.٠','١٬٢٣٤','١٫٢٫٣','١،٥','−١'])
            assert.ok(Number.isNaN(decimalValue(input,locale,3)),locale+' '+input);
        assert.ok(Number.isNaN(decimalValue('١٫٥',locale,0)));
    }
});

test('localized decimal and digit entry respects weight and currency precision',()=>{
    assert.equal(decimalValue('0,305','de-DE',3),.305);
    assert.equal(decimalValue('٠٫٣٠٥','ar-EG',3),.305);
    assert.equal(decimalValue('120','ja-JP',0),120);
    assert.ok(Number.isNaN(decimalValue('12.5','ja-JP',0)));
    for (const raw of ['1.0001','0,1.5','1,2,3','1e3','-2','']) assert.ok(Number.isNaN(decimalValue(raw,'de-DE',3)));
});

test('stable monitoring clears old values on invalid data and unsubscribes on exit',()=>{
    const readings=[];
    let receive,seed,stops=0,broadcasts=0;
    const window={electronAPI:{hardware:{
        onUsbData(fn){receive=fn;return ()=>{stops++;};},
        async broadcastWeight(){broadcasts++;}
    }}};
    const file=new URL('../../static/script/js/modules/js/weight-bridge.js',import.meta.url);
    vm.runInNewContext(readFileSync(file,'utf8'),{window,setTimeout:fn=>{seed=fn;}});
    const stop=window.WeightBridge.startMonitoring(value=>readings.push(value),{stableOnly:true});
    receive({weight:.305,stable:true});
    receive({weight:.499,stable:false});
    receive({weight:.5});
    receive({weight:.5,stable:true,isValid:false});
    receive('0.4');
    assert.deepEqual(readings,[.305,null,null,null,null]);
    stop();
    stop();
    seed();
    assert.equal(stops,1);
    assert.equal(broadcasts,0);
});
