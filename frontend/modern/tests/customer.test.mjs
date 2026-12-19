import test from 'node:test';
import assert from 'node:assert/strict';
import {fieldsForCheckout} from '../customer.mjs';
import {checkout} from '../checkout.mjs';

test('checkout fields are optional, required or absent and cannot add arbitrary properties',()=>{
    assert.deepEqual(fieldsForCheckout([]),[{key:'name',required:true}]);
    assert.deepEqual(fieldsForCheckout(['city','date_of_birth:required','unknown','phone']),[
        {key:'name',required:true},{key:'phone',required:false},
        {key:'date_of_birth',required:true},{key:'city',required:false}
    ]);
});
test('creation is unavailable without a field policy and ignores a late reply from another branch',async()=>{
    let branch='one', reply;
    const client={
        local:{get:key=>key==='userid'?'cashier':branch},
        post(params,done){reply=done;}
    };
    const session={branch,user:'cashier'};
    assert.equal(checkout(client,session).createCustomer,undefined);
    const api=checkout(client,{...session,customerFields:[]});
    const saved=api.createCustomer({name:'Test customer'});
    branch='two';
    reply({data:{_id:'record',name:'Test customer'}});
    await assert.rejects(saved,/branch changed/);
});
test('a missing customer ID requires a lookup instead of retrying a possible write',async()=>{
    const api=checkout({
        local:{get:key=>key==='userid'?'cashier':'one'},
        post(params,done){done({data:{name:'Shopper'}});}
    },{branch:'one',user:'cashier',customerFields:[]});
    await assert.rejects(api.createCustomer({name:'Shopper'}),{uncertain:true});
});

test('receipt contact is restricted to the opted-in selection and excludes unrelated details',async()=>{
    const person={id:'one',name:'Shopper'}, phone='+447700900123';
    const client={
        local:{get:key=>key==='userid'?'cashier':'one'},
        post(params,done){done({data:person});},
        get(params,done){done({suggestions:[{...person,phone,email:'example@example.invalid'}]});}
    };
    for(const automaticReceipt of [undefined,false,'true',true]){
        const api=checkout(client,{branch:'one',user:'cashier',customerFields:['phone'],automaticReceipt});
        const expected=automaticReceipt===true?{...person,receiptPhone:phone}:person;
        assert.deepEqual(await api.findCustomers('Shopper'),[expected]);
        assert.deepEqual(await api.createCustomer({name:person.name,phone}),expected);
        assert.deepEqual(await api.createCustomer({name:person.name,phone,allow_shared_phone:true}),person);
    }
});
