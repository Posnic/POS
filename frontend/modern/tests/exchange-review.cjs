'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,recorded,selection,mode})=>{
    assert.equal(selection.id,String(recorded._id));
    const snapshot=async()=>Promise.all(['sales','items','stocklogs','cashregister','transaction'].map(name=>
        db.collection(name).find({}).sort({_id:1}).toArray()));
    const before=await snapshot();
    const item=before[1].find(row=>row.name==='Cinnamon Roll');
    const request={
        register_id:selection.register_id,
        items:[{item_id:String(item._id),item_quantity:1,item_price:1}],
        customer_id:'',extra_discount_type:'price',extra_discount:0,
        exchangeReturn:{...selection,amount:500,credit:500}
    };
    const post=body=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
        url:'sales/modern/total',data:JSON.stringify(body),quietStatuses:[403,404,409,422]
    },data=>resolve({status:200,data}),xhr=>resolve({status:xhr.status}))),body);
    let previous;
    for(const [discount,price,direction,difference] of [[0,60,'collect',24],[24,36,'even',0],[25.01,34.99,'refund',1.01]]){
        const body={...request,extra_discount:discount};
        const response=await post(body);
        assert.equal(response.status,200,JSON.stringify(response));
        const {exchangeReview:review}=response.data;
        assert.equal(review.credit,36);
        assert.equal(review.price,price);
        assert.equal(review.direction,direction);
        assert.equal(review.difference,difference);
        assert.equal(review.approval,['manager','card'].includes(mode));
        assert.equal(review.number,recorded.sales_id);
        assert.ok(review.revision && review.revision!==previous);
        assert.equal((await post(body)).data.exchangeReview.revision,review.revision);
        previous=review.revision;
        console.log('PASS exchange preview',review.credit,review.price,direction,difference);
    }
    assert.equal((await post({...request,exchangeReturn:{...selection,revision:'stale'}})).status,409);
    assert.equal((await post({...request,exchangeReturn:{...selection,id:'000000000000000000000000'}})).status,404);
    assert.deepEqual(await snapshot(),before);
    console.log('PASS stale and missing originals rejected, preview did not change bills, stock, drawer or ledger');
};
