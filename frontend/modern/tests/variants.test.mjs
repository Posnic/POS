import test from 'node:test';
import assert from 'node:assert/strict';
import {families,matrix} from '../variants.mjs';
import {checkout} from '../checkout.mjs';

const make=(id,variant)=>({id,variant,axis:'Colour / Size',family:'tea'});
test('one tile per family in shelf order with sparse axes and literal names',()=>{
    const groups=families([make('a','Blue / S'),{id:'b'},make('c','__proto__ / M'),make('d','Blue / L')]);
    assert.deepEqual(groups.map(rows=>rows.map(r=>r.id)),[['a','c','d'],['b']]);
    const shape=matrix(groups[0]);
    assert.deepEqual(shape.axes,['Colour','Size']);
    assert.deepEqual(shape.groups.get('Blue').map(r=>r.label),['S','L']);
    assert.deepEqual(shape.groups.get('__proto__').map(r=>r.item.id),['c']);
});
test('ambiguous separators, conflicting labels and one group stay a flat list',()=>{
    const a=make('a','Red / S');
    for (const b of [make('b','Blue / Green / S'),make('b','Blue'),make('b','Red / M'),
        {...make('b','Blue / M'),axis:'Tone / Size'}]) assert.equal(matrix([a,b]),null);
});
test('duplicate option pairs keep separate SKUs in a flat list',()=>{
    const products=[make('a','Blue / S'),make('b','Green / M'),make('c','Blue / S')];
    assert.equal(matrix(products),null);
    assert.deepEqual(families(products)[0].map(item=>item.id),['a','b','c']);
});
test('a page uses one request and rejects stale branch results and non-advancing offsets',async()=>{
    let branch='one';
    const calls=[];
    const api=checkout({
        local:{get:k=>k==='userid'?'cashier':branch},
        get(params,resolve){calls.push({params,resolve});}
    },{branch,user:'cashier',image:x=>x});
    const page=api.loadTiles(48);
    assert.deepEqual(calls[0].params.data,{limit:48,offset:48,tile_page:'true',paginate:'true'});
    const items=Array.from({length:200},(_,i)=>({item_id:String(i),variant_group_id:'coat',variant_value:'Blue / '+i,
        variant_axis:'Colour / Size',variant_parent_name:'Coat',item_name:'Coat '+i,selling_price:8}));
    calls[0].resolve({data:{items,next_offset:48}});
    const result=await page;
    assert.equal(result.next,null);
    assert.equal(families(result.products).length,1);
    assert.equal(result.products[199].variant,'Blue / 199');
    assert.equal(calls.length,1);
    const stale=api.loadTiles(96);
    branch='two';
    calls[1].resolve({data:{items}});
    await assert.rejects(stale,/branch changed/);
});
