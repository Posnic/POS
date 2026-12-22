'use strict';

const assert = require('node:assert/strict');
const api = require('node:module').createRequire(require.resolve('../../../api/package.json'));

// Kill only this isolated writer after its first durable stock receipt.
// The browser, HTTP host and synthetic shop survive, as on a reconnect.
if (require.main === module && process.send) {
    process.once('message',async ({id,receipt,itemId,quantity,retry})=>{
        assert.match(process.env.MONGODB_URI,/^mongodb:\/\/127\.0\.0\.1:\d+\/new_sale_review(?:\?|$)/);
        const {MongoClient,ObjectId}=api('mongodb');
        const client=await MongoClient.connect(process.env.MONGODB_URI);
        const db=client.db();
        const expected=await db.collection('sales').findOne({_id:new ObjectId(id)});
        assert.equal(expected.payment_status,'Unpaid');
        const doc={$where:{$expr:{$eq:['$$ROOT',{$literal:expected}]}},set(){},markModified(){}};
        const recovery=await api('./src/services/held-edit-reservation').claim(db,doc,expected,receipt,[],retry);
        const Repository=api('./src/repositories/item.repository');
        const items=new Repository();
        items.getCollection=async()=>db.collection('items');
        const applied=await recovery.deduct(items,new ObjectId(itemId),quantity);
        assert.equal(applied.available_quantity,7);
        process.exit(73);
    });
}

module.exports=function interruptWriter(){
    const module=api('./src/services/held-edit-reservation');
    const original=module.claim;
    module.claim=async function(db,doc,expected,receipt,movements,retry){
        module.claim=original;
        const child=require('node:child_process').fork(__filename,[],{execArgv:[],timeout:30000,windowsHide:true});
        const exited=require('node:events').once(child,'exit');
        child.send({retry,id:String(doc._id),receipt,itemId:String(movements[0].item_id),quantity:movements[0].stock_quantity});
        const [code]=await exited;
        console.log('Isolated edit writer exit',code);
        assert.equal(code,73);
        throw new Error('Writer exited before saving sale');
    };
};
