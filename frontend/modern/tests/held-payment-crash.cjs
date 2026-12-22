'use strict';

const assert=require('node:assert/strict');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));
const {BSON,ObjectId}=api('mongodb');

// Run the actual payment service in a separate process against the same
// disposable shop. Exit without any service catch or finally handlers.
if(require.main===module && process.send){
    process.once('message',async buffer=>{
        assert.match(process.env.MONGODB_URI,/^mongodb:\/\/127\.0\.0\.1:\d+\/new_sale_review(?:\?|$)/);
        const {args,stage}=BSON.deserialize(buffer);
        const scope=args[3];
        await api('mongoose').connect(process.env.MONGODB_URI);
        const Base=api('./src/models/base.model');
        Base.license=new ObjectId(scope.licenseId);
        Base.loggedUser=new ObjectId(scope.userId);
        Base.currentBranch=new ObjectId(scope.branchId);
        const service=api('./src/services/sale.service');
        const [target,name]=stage==='afterUnlock'?[api('mongodb').Collection.prototype,'updateOne']:
            stage==='afterSale'?[api('./src/repositories/sale.repository'),'save']:
            stage==='afterLog'?[api('./src/repositories/stock-log.repository').prototype,'createStockLog']:
            [api('./src/repositories/register.repository').prototype,'updateSaleRegisterEntry'];
        const write=target[name];
        target[name]=async function(...values){
            const result=await write.apply(this,values);
            if(stage==='afterUnlock'){
                if(this.collectionName!=='sales'||!values[0].hold_settlement_id||!values[1].$unset)return result;
                assert.equal(result.modifiedCount,1);
                process.exit(74);
            }
            assert.ok(stage==='afterSale'?result?.payment_status==='Paid':result?.status);
            process.exit(74);
        };
        const answer=await service.processSale(...args);
        throw new Error('Writer missed '+stage+' '+answer.message);
    });
}

module.exports=function interrupt(stage){
    const service=api('./src/services/sale.service');
    const original=service.processSale;
    service.processSale=async function(...args){
        service.processSale=original;
        const child=require('node:child_process').fork(__filename,[],{
            serialization:'advanced',execArgv:[],timeout:30000,windowsHide:true,
        });
        const exited=require('node:events').once(child,'exit');
        child.send(BSON.serialize({args,stage}));
        const [code]=await exited;
        console.log('Payment writer',stage,'exit',code);
        assert.equal(code,74);
        throw new Error('Payment writer stopped');
    };
};
