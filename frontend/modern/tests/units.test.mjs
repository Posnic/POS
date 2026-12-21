import test from 'node:test';
import assert from 'node:assert/strict';
import {canSell, fitsStock, lineKey, remainingBase, unitChoices, stockAdjustment, showStock} from '../units.mjs';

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

test('decimal pack selection ignores machine noise but never an entire stock step',()=>{
    assert.equal(fitsStock(1,.2,.3-.1),true);
    assert.equal(fitsStock(1,.2,.199999999),false);
    assert.equal(fitsStock(3,.1,.3),true);
    assert.equal(fitsStock(1,.000000001,0),false);
    assert.equal(fitsStock(1,.000000001,.000000001),true);
});

test('stock guidance picks the smallest sufficient step without changing the cart',()=>{
    let stock=12;
    const item={id:'bread',baseUnit:'piece',price:40,get available(){return stock;},units:[{unit:'Box',factor:6,price:215}]};
    const [piece,box]=unitChoices(item);
    const singles={item:piece,count:1},boxes={item:box,count:2};
    for(const order of [[boxes,singles],[singles,boxes]]){
        const cart=new Map(order.map(line=>[lineKey(line.item),line]));
        stock=12;
        assert.deepEqual(stockAdjustment(cart,item.id),{line:singles,required:13});
        for(stock of [11,7,6,0])assert.equal(stockAdjustment(cart,item.id).line,boxes);
        stock=13;
        assert.equal(stockAdjustment(cart,item.id),undefined);
        assert.equal(stockAdjustment(cart,'other'),undefined);
        assert.deepEqual([...cart.values()],order);
        assert.deepEqual([singles.count,boxes.count],[1,2]);
    }
});

test('stock guidance preserves decimal conversions and the stock display preference',()=>{
    const item={id:'food',baseUnit:'kg',available:0.6,units:[{unit:'100 g',factor:0.1,price:5}]};
    const [kg,pack]=unitChoices(item);
    const line={item:pack,count:2};
    const cart=new Map([[lineKey(kg),{item:kg,count:.5}],[lineKey(pack),line]]);
    assert.deepEqual(stockAdjustment(cart,item.id),{line,required:.7});
    assert.equal(showStock(item),true);
    assert.equal(showStock({fields:['sku']}),false);
    assert.equal(showStock({fields:['stock']}),true);
});
