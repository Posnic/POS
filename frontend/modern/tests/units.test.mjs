import test from 'node:test';
import assert from 'node:assert/strict';
import {canSell, lineKey, remainingBase, unitChoices} from '../units.mjs';

test('a smaller unit remains selectable below one base unit and shares the latest balance',()=>{
    let stock=1;
    const item={id:'flour',baseUnit:'kg',price:80,get available(){return stock;},
        units:[{unit:'100 g',factor:.1,price:null},{unit:'Bag',factor:2,price:145}]};
    const [kg,portion,bag]=unitChoices(item);
    assert.deepEqual([kg.price,portion.price,bag.price],[80,8,145]);
    assert.notEqual(lineKey(kg),lineKey(portion));
    assert.equal(lineKey(portion),lineKey(unitChoices(item)[1]));
    const cart=new Map([[lineKey(portion),{item:portion,count:9}]]);
    assert.equal(remainingBase(kg,cart),.1);
    assert.ok(canSell(item,remainingBase(item,cart)));
    stock=.9;
    assert.equal(remainingBase(portion,cart),0);
    assert.equal(canSell(item,remainingBase(item,cart)),false);
});

test('the same product in different units reserves stock together and leaves unrelated products alone',()=>{
    const item={id:'bread',baseUnit:'piece',price:40,available:13,units:[{unit:'Box',factor:6,price:215}]};
    const [piece,box]=unitChoices(item);
    const cart=new Map([[lineKey(piece),{item:piece,count:1}],[lineKey(box),{item:box,count:2}]]);
    assert.equal(remainingBase(item,cart),0);
    assert.equal(remainingBase({...item,id:'other'},cart),13);
    cart.delete(lineKey(piece));
    assert.equal(remainingBase(box,cart),1);
});
