import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {checkout} from '../checkout.mjs';

test('the offline manifest includes every local module imported by Modern',()=>{
    const read=relative=>readFileSync(new URL(relative,import.meta.url),'utf8');
    const manifest=read('../../gulpfile.js/index.js').match(/modern\/\{([^}]+)\}\.mjs/)[1].split(',');
    const imports=new Set(['entry','classic-handoff']);
    for(const name of imports){
        assert.ok(manifest.includes(name),'Missing from copyModern: '+name);
        const source=read('../'+name+'.mjs');
        for(const [,dependency] of source.matchAll(/['"]\.\/([a-z0-9-]+)\.mjs['"]/g))imports.add(dependency);
    }
    assert.ok(imports.has('quotation'));
});

test('quotation recovery checks only its identity in the active shift',async()=>{
    const local={branch_id_set:'branch',userid:'user',cash_register_id:'shift'};
    const posted=[];
    const client={local:{get:key=>local[key]},post(options,resolve){
        posted.push(options);
        resolve({number:'QUO-000008'});
    }};
    const session={branch:'branch',user:'user',register:{id:'shift'}};
    assert.equal(checkout(client,session).quotationClient,undefined);
    const {quotationClient}=checkout(client,{...session,canQuote:true});
    const identity={key:'attempt',revision:'decision'};
    assert.equal(await quotationClient.submit({...identity,items:['ignored']}),'QUO-000008');
    assert.equal(posted[0].url,'sales/modern/quotation');
    assert.deepEqual(JSON.parse(posted[0].data),{...identity,checkOnly:true,register_id:'shift'});
    for(const name of Object.keys(local)){
        const saved=local[name];
        local[name]='changed';
        await assert.rejects(quotationClient.submit(identity,{items:[]}),/changed/);
        local[name]=saved;
    }
    assert.equal(posted.length,1);
});

test('invoice reads are independent of quotes and reject a change of branch during a read',async()=>{
    const local={branch_id_set:'branch',userid:'user',cash_register_id:'shift'};
    const client={local:{get:key=>local[key]},post(options,resolve){
        assert.equal(options.url,'sales/modern/invoices');
        assert.equal(JSON.parse(options.data).register_id,'shift');
        local.branch_id_set='other';
        resolve({rows:[]});
    }};
    const session={branch:'branch',user:'user',register:{id:'shift'}};
    assert.equal(checkout(client,session).invoiceClient,undefined);
    const sale=checkout(client,{...session,canInvoice:true});
    assert.equal(sale.quotationClient,undefined);
    await assert.rejects(sale.invoiceClient.read({page:1}),/changed/);
});
