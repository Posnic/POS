'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,recorded,selection,mode,fixture})=>{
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
    let previous,command;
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
        if(process.env.POSNIC_TEST_EXCHANGE_SETTLE===direction)
            command={...body,exchangeRevision:review.revision,idempotencyKey:require('node:crypto').randomUUID()};
        previous=review.revision;
        console.log('PASS exchange preview',review.credit,review.price,direction,difference);
    }
    assert.equal((await post({...request,exchangeReturn:{...selection,revision:'stale'}})).status,409);
    assert.equal((await post({...request,exchangeReturn:{...selection,id:'000000000000000000000000'}})).status,404);
    assert.deepEqual(await snapshot(),before);
    console.log('PASS stale and missing originals rejected, preview did not change bills, stock, drawer or ledger');
    if(!command)return;
    const send=body=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
        url:'sales/modern/exchange-confirm',data:JSON.stringify(body),quietStatuses:[403,409,422]
    },data=>resolve({status:200,data:data.data}),xhr=>resolve({status:xhr.status,message:xhr.responseJSON?.message}))),body);
    assert.equal((await send({...command,exchangeRevision:'old'})).status,409);
    if(['manager','card'].includes(mode)){
        assert.equal((await send(command)).status,403);
        const approve=()=>page.evaluate(({pin,id})=>new Promise(resolve=>PosnicPro.post({
            url:'authorizations/verify-pin',data:JSON.stringify({action:'refund',sale_id:id,pin})
        },data=>resolve(data.data.approval_token),()=>resolve(null))),{pin:fixture.managerPin,id:selection.id});
        assert.equal(await approve(),null);
        assert.deepEqual(await snapshot(),before);
        command.refundApproval=await approve();
        assert.ok(command.refundApproval);
    }
    if(mode==='shift'){
        const unavailable={...command,idempotencyKey:require('node:crypto').randomUUID()};
        await db.collection('items').updateOne({_id:item._id},{$set:{available_quantity:0}});
        try{
            assert.equal((await send(unavailable)).status,409);
            assert.equal(await db.collection('sales').countDocuments(),1);
            assert.equal(await db.collection('stocklogs').countDocuments(),before[2].length);
        }finally{
            await db.collection('items').updateOne({_id:item._id},{$set:{available_quantity:item.available_quantity}});
        }
        assert.equal((await send(unavailable)).status,409);
        assert.deepEqual(await snapshot(),before);
        console.log('PASS stock shortage before refund and blocked retry after restock');
    }
    const repository=require('../../../api/src/repositories/sale.repository');
    const insert=repository.createSaleUnique;
    let interrupted=false,result;
    if(mode==='shift')repository.createSaleUnique=async function(...args){
        const row=await insert.apply(this,args);
        if(!args[0].exchange_origin)return row;
        interrupted=true;
        throw Error('Synthetic lost insert acknowledgement');
    };
    try{
        result=await send(command);
    }finally{repository.createSaleUnique=insert;}
    if(mode==='shift')assert.ok(interrupted,JSON.stringify(result));
    if(process.env.POSNIC_TEST_EXCHANGE_LOST){
        assert.equal(result.status,503);
        const state=await snapshot();
        result=await send(command);
        assert.equal(result.data?.duplicate,true);
        assert.deepEqual(await snapshot(),state);
        console.log('PASS lost confirmation recovered without replay');
    }
    console.log('Exchange response',result);
    assert.equal(result.status,200);
    const after=await snapshot();
    const retry=await send(command);
    assert.equal(retry.data?.duplicate,true);
    assert.equal(retry.data._id,result.data._id);
    assert.equal((await send({...command,extra_discount:30})).status,409);
    assert.deepEqual(await snapshot(),after);
    const [sales,items,logs,registers]=after;
    assert.equal(sales.length,2);
    const original=sales.find(row=>String(row._id)===selection.id);
    const replacement=sales.find(row=>String(row._id)===result.data._id);
    const ret=original.items_return[0].returnArray;
    assert.equal(original.items_return.length,1);
    assert.equal(ret.exchange.replacement_id,result.data._id);
    assert.equal(replacement.exchange_origin.return_id,ret.returnId);
    assert.equal(replacement.exchange_origin.sale_id,selection.id);
    assert.equal(items.find(i=>i.name==='Croissant').available_quantity,99);
    assert.equal(items.find(i=>i.name==='Cinnamon Roll').available_quantity,item.available_quantity-1);
    assert.equal(logs.length,before[2].length+2);
    const rows=registers[0].register_sales;
    assert.equal(rows.length,2);
    assert.equal(replacement.exchange_origin.completed,true);
    const journal=db.collection('sale_exchange_commands');
    assert.equal(await journal.countDocuments({state:'done'}),1);
    await journal.updateOne({state:'done'},{$set:{state:'started'},$unset:{result:''}});
    await db.collection('sales').updateOne({_id:replacement._id},{$unset:{'exchange_origin.completed':''}});
    const pending=await snapshot();
    assert.equal((await send(command)).status,409);
    assert.deepEqual(await snapshot(),pending);
    await db.collection('sales').updateOne({_id:replacement._id},{$set:{'exchange_origin.completed':true}});
    const recovered=await send(command);
    assert.deepEqual(recovered,retry);
    assert.deepEqual(await snapshot(),after);
    console.log('PASS lost journal finish recovered from reciprocal links');
    const expected={collect:121,even:97,refund:95.99}[process.env.POSNIC_TEST_EXCHANGE_SETTLE];
    assert.equal(registers[0].opening_float,25);
    const Repository=require('../../../api/src/repositories/register.repository');
    const Register=require('../../../api/src/models/register.model');
    const model=new Register();
    model.branchId=registers[0].branch_id;
    model.licenseId=registers[0].license;
    model.getCollection=async()=>db.collection('cashregister');
    const register=new Repository(model);
    const report=await register.cashRegisterOpenManualModel(String(registers[0].register_id));
    assert.equal(report.data.paymentTally.Cash,expected);
    assert.equal(register._expectedCashAtClose(registers[0]),expected);
    console.log('PASS expected and live drawer',expected);
    assert.equal(rows.reduce((sum,r)=>sum+Math.round(r.register_amount*100),0),Math.round(expected*100)-2500);
    console.log('PASS linked exchange, retry, unchanged duplicate, stock and drawer',rows.map(r=>r.register_amount));
};
