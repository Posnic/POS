'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');

async function setup(t){
    const {availableTables}=await import('../frontend/modern/available-tables.mjs');
    const dom=new JSDOM('<main><p></p><a href="#floor">Orders</a></main>',{url:'https://example.invalid/till'});
    const {window:w}=dom;
    const doc=w.document;
    const before={document:global.document,window:global.window};
    global.document=doc;
    global.window=w;
    t.after(()=>{
        w.close();
        for(const [key,value] of Object.entries(before)){
            if(value===undefined)delete global[key];
            else global[key]=value;
        }
    });
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
    const query=selector=>doc.querySelector(selector);
    const scope={user:'a',branch:'1'};
    const requests=[];
    const client={get(options,success,fail){requests.push({options,success,fail});}};
    const key=(key,more={})=>doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',
        {key,bubbles:true,cancelable:true,...more}));
    const reply={...scope,tables:Array.from({length:18},(_,i)=>({
        id:String(i+1).padStart(24,'0'),label:'Seat '+(i+1),area:i<9?'Garden':'内庭',capacity:2,maximum:4
    }))};
    query('a').focus();
    availableTables(query('main'),query('p'),query('a'),client,()=>({...scope}),(_,v)=>v);
    return {doc,w,query,key,scope,requests,reply};
}

test('available tables load only on request, reject stale replies and release focus',async t=>{
    const {doc,w,query,key,scope,requests,reply}=await setup(t);
    key('F2',{ctrlKey:true});
    assert.equal(requests.length,0);
    key('F2');
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].options.data,{kind:'available-tables',expectedUser:'a',expectedBranch:'1'});
    query('footer button').click();
    requests[1].success(reply);
    requests[0].fail();
    assert.equal(query('#seat-list').childElementCount,18);
    const input=query('input');
    input.value='aRd';
    input.dispatchEvent(new w.Event('input'));
    assert.equal(query('#seat-list').childElementCount,9);
    key('Enter');
    assert.equal(doc.activeElement,query('#seat-list button'));
    assert.equal(w.sessionStorage.length,0);
    key('ArrowUp');
    assert.equal(doc.activeElement,input);
    scope.branch='2';
    w.dispatchEvent(new w.Event('storage'));
    assert.equal(query('dialog'),null);
    assert.equal(doc.activeElement,query('a'));
    key('F2');
    assert.equal(requests.length,2);
});

test('a mismatched branch reveals no table, retry keeps a literal name and selection only requests confirmation',async t=>{
    const {w,query,key,requests,reply}=await setup(t);
    key('F2');
    requests[0].success({...reply,branch:'another'});
    assert.equal(query('#seat-list').childElementCount,0);
    assert.equal(query('footer button').textContent,'Retry');
    query('footer button').click();
    reply.tables[0].label='<b>Patio 8</b>';
    requests[1].success(reply);
    const input=query('input');
    input.value='tIO 8';
    input.dispatchEvent(new w.Event('input'));
    assert.equal(query('#seat-list').childElementCount,1);
    assert.equal(query('#seat-list bdi').textContent,reply.tables[0].label);
    assert.equal(query('#seat-list b'),null);
    key('Enter',{isComposing:true});
    assert.equal(w.sessionStorage.length,0);
    key('Enter');
    assert.equal(w.sessionStorage.length,0);
    assert.equal(query('[name=guests]').required,false);
    query('form [type=submit]').click();
    const choice=JSON.parse(w.sessionStorage.getItem('posnic.seat-choice.v1'));
    assert.equal(choice.table,reply.tables[0].id);
    assert.equal(choice.guests,0);
    assert.deepEqual(Object.keys(choice).sort(),['at','branch','guests','table','user']);
    assert.equal(requests.length,2);
    assert.equal(w.location.hash,'#floor');
});

test('configured occupancy, seating claims, closing and cleaning stay off the available list',async()=>{
    const {availableTables}=require('../api/src/services/captain-tables');
    const scope={license:'shop',branchId:'b',branch:{captain_table_cleaning:true}};
    const rows=Array.from({length:5},(_,index)=>({_id:String(index+1),tableorder_value:'Seat '+(index+1),
        area:'Patio',capacity:4,max_capacity:6,privateField:'omit'}));
    rows[2].service_state='cleaning';
    rows[3].floor_close={completed:false};
    const db={collection:name=>{
        if(name==='table_seating')return {findOne:async filter=>{
            assert.deepEqual(filter,{_id:'shop:b'});
            return {claims:[{id:'group',state:'reserved',tables:['2'],primary:'2'}]};
        }};
        assert.ok(['sales','tableorder'].includes(name));
        return {find:filter=>{
            assert.equal(filter.license,scope.license);
            assert.equal(filter.branch_id,scope.branchId);
            return {sort(){return this;},toArray:async()=>name==='sales'?
                [{_id:'bill',table_number:'Seat 1',person_count:2}]:rows};
        }};
    }};
    assert.deepEqual(await availableTables(db,scope),[{id:'5',label:'Seat 5',area:'Patio',capacity:4,maximum:6}]);
    scope.branch.captain_table_cleaning=false;
    assert.deepEqual((await availableTables(db,scope)).map(t=>t.id),['3','5']);
});

test('required party fits the selected table and survives a change of table',async t=>{
    const {w,query,key,requests,reply}=await setup(t);
    key('F2');
    requests[0].success({...reply,guestsRequired:true});
    query('#seat-list button').click();
    const count=query('[name=guests]');
    assert.equal(count.required,true);
    assert.equal(count.checkValidity(),false);
    for(const value of ['0','1.5','5']){
        count.value=value;
        query('form [type=submit]').click();
        assert.equal(w.sessionStorage.length,0);
    }
    query('.party-sizes [value="3"]').click();
    query('form footer button').click();
    query('#seat-list button:nth-child(2)').click();
    assert.equal(query('[name=guests]').value,'3');
    query('form [type=submit]').click();
    const choice=JSON.parse(w.sessionStorage.getItem('posnic.seat-choice.v1'));
    assert.equal(choice.table,reply.tables[1].id);
    assert.equal(choice.guests,3);
});

test('party size narrows the current floor locally and remains separate from seating confirmation',async t=>{
    const {doc,w,query,key,requests,reply}=await setup(t);
    key('F2');
    reply.tables[2].maximum=6;
    reply.tables[0].maximum=0;
    requests[0].success(reply);
    const size=query('.seat-filters input[type=number]');
    const change=value=>{ size.value=value; size.dispatchEvent(new w.Event('input')); };
    const names=()=>Array.from(doc.querySelectorAll('#seat-list button'),b=>b.firstChild.textContent);
    change('6');
    assert.deepEqual(names(),['Seat 3','Seat 1']);
    assert.match(query('#seat-list button:last-child').textContent,/Not configured/);
    assert.equal(requests.length,1);
    size.focus();
    key('Enter');
    assert.equal(doc.activeElement,query('#seat-list button'));
    query('#seat-list button').click();
    assert.equal(query('[name=guests]').value,'6');
    query('.party-sizes [value="4"]').click();
    query('form footer button').click();
    assert.equal(size.value,'4');
    assert.equal(names().length,18);
    for(const value of ['0','2.5','1001']){
        change(value);
        assert.deepEqual(names(),[]);
    }
    change('6');
    query('footer button').click();
    requests[1].success({...reply,tables:reply.tables.slice(1)});
    assert.deepEqual(names(),['Seat 3']);
    change('');
    assert.equal(names().length,17);
    query('#seat-list button').click();
    assert.equal(query('[name=guests]').value,'');
    assert.equal(w.sessionStorage.length,0);
});
