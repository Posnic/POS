'use strict';

const assert=require('node:assert/strict');

// Same customer work in each layout. Foreign and retired rates must never
// become suggestions, and a one-off service must not create a stock item.
exports.seed=async db=>{
    const {license,_id:branch_id}=await db.collection('branches').findOne({});
    const other=()=>new branch_id.constructor();
    const taxes=db.collection('grouptax');
    const tax=await taxes.insertOne({license,branch_id,name:'Local tax',rate:10});
    await taxes.insertMany([
        {license,branch_id:other(),name:'Other outlet',rate:16},
        {license:other(),branch_id,name:'Other shop',rate:20},
        {license,branch_id,name:'Archived',rate:6,del_status:1},
        {license,branch_id,name:'Retired',rate:7,is_deleted:true},
    ]);
    return String(tax.insertedId);
};

exports.changeRate=async db=>{
    const {matchedCount}=await db.collection('grouptax').updateOne({name:'Local tax',rate:10},{$set:{rate:12}});
    assert.equal(matchedCount,1);
};

exports.check=(doc,step)=>{
    assert.equal(doc.total,47);
    assert.equal(doc.tax_total,4.27);
    const actual=doc.items.map(l=>[l.kind,l.item_name,l.qty,l.unit_price,l.tax_name,l.tax_value,l.tax_type,l.tax_amount,l.line_total]);
    assert.deepEqual(actual,[
        ['custom','Cake decoration',2,12.5,'Local tax',10,'inclusive',2.27,25],
        ['custom','Setup',1,20,'Local tax',10,'exclusive',2,22],
    ]);
    assert.ok(doc.items.every(l=>!l.item_id));
    console.log('PASS',step,'custom tax breakdown',JSON.stringify(actual),'total',doc.total,'tax',doc.tax_total);
};
