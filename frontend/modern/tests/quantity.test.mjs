import test from 'node:test';
import assert from 'node:assert/strict';
import {readQuantity} from '../quantity.mjs';
import {canSell,remainingBase,unitChoices,lineKey} from '../units.mjs';

test('quantity accepts locale separators and digits while rejecting unsafe precision and silent rounding',()=>{
    assert.equal(readQuantity('١٫٢٥','ar-EG',{},2),1.25);
    assert.equal(readQuantity('1,375','de-DE',{},2),1.375);
    assert.equal(readQuantity('0.001','en',{},.001),.001);
    for (const value of ['0','0.0001','1,000','-1','1e2','NaN','','100000.001'])
        assert.throws(()=>readQuantity(value,'en',{},Infinity),/positive/);
    assert.throws(()=>readQuantity('1','en',{},Infinity,99999.5),/limit/);
    assert.equal(readQuantity('0.5','en',{},Infinity,99999.5),.5);
});

test('whole packs and loose stock share a balance across units',()=>{
    const item={id:'rice',baseUnit:'kg',available:13.5,units:[{unit:'sack',factor:6,whole_units:true}]};
    const [loose,sack]=unitChoices(item);
    const cart=new Map([[lineKey(loose),{item:loose,count:1.5}]]);
    assert.throws(()=>readQuantity('1.5','en',sack,remainingBase(item,cart)),/whole/);
    assert.equal(readQuantity('2','en',sack,remainingBase(item,cart)),2);
    cart.set(lineKey(sack),{item:sack,count:2});
    assert.throws(()=>readQuantity('0.1','en',loose,remainingBase(item,cart)),/stock/);
    assert.equal(canSell(item,0,true),false);
    assert.equal(canSell(item,.5,false),false);
    assert.equal(canSell(item,.5,true),true);
    assert.equal(readQuantity('2','en',sack,Infinity),2);
});
