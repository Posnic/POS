const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(require.resolve('../order/indexedDB.js'), 'utf8');
const start = source.indexOf('async function syncChangedProducts');
const end = source.indexOf('async function saveKioskImages', start);
const sync = new Function('getDB','STORE_NAME','waitingForTodaysPrice',source.slice(start,end)+';return syncChangedProducts;');
const product = {id:'tea',price:40,parcel_charge:0,translations:[],modifier_groups:[{price:1}]};
async function compare(next) {
    const request = {result:[structuredClone(product)]};
    const writes = [];
    const store = {getAll:()=>request, put:item=>writes.push(item)};
    const tx = {objectStore:()=>store};
    const getDB = async () => ({transaction:()=>tx});
    const pending = sync(getDB,'products',p=>!p.price)([next]);
    await Promise.resolve();
    request.onsuccess();
    tx.oncomplete();
    const changes = await pending;
    assert.equal(changes.updated,writes.length);
    return changes;
}
test('identical nested fields are stable, price-only edits patch cards',async()=>{
    assert.equal((await compare(product)).updated,0);
    const changes=await compare({...product,price:75});
    assert.equal(changes.updated,1);
    assert.equal(changes.structuralChange,false);
});
test('parcel, extra, translation and market price changes rebuild affected menu controls',async()=>{
    for(const edit of [{parcel_charge:10},{modifier_groups:[{price:2}]},{translations:[{name:'Tea'}]},{price:0}]){
        assert.equal((await compare({...product,...edit})).structuralChange,true);
    }
});
