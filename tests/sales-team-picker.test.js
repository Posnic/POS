'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/salesperson.js'),'utf8');
const badge='PNSELL1-00000000-0000-4000-8000-000000000154';
function setup(view, extra=[]){
    const {window}=new JSDOM('<main></main>',{runScripts:'outside-only'});
    window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new window.Event('close'));};
    window.eval(source);
    const mount=window.document.querySelector('main');
    const people=[{id:'1',code:'S014',name:'Meena'},{id:'2',code:'S015',name:'Maya'},...extra];
    let resolve;
    const picker=window.salespersonPicker(mount,{
        get(_,done){done({data:{mode:'optional',people}});},
        post(_,done){resolve=done;}
    },null,null,null,view);
    picker.scan(badge);
    resolve({data:{id:'1',via:'badge'}});
    return {window,mount,picker,reply:id=>resolve({data:{id,via:"badge"}})};
}
test('reselecting the same seller keeps the original badge credit',()=>{
    const {window,mount,picker}=setup();
    mount.querySelector('.seller-trigger').click();
    mount.querySelector('[role=option]').click();
    assert.equal(picker.value(),badge);
    assert.equal(picker.valid(),true);
});
test('Classic replacement and clear require confirmation',()=>{
    const {window,mount,picker}=setup();
    let calls=0;
    window.confirm=()=>++calls>1;
    function choose(){
        mount.querySelector('.seller-trigger').click();
        mount.querySelectorAll('[role=option]')[1].click();
    }
    choose();
    assert.equal(picker.value(),badge);
    choose();
    assert.equal(picker.value(),'S015');
    mount.querySelector('.seller-trigger').click();
    mount.querySelector('.seller-clear').click();
    assert.equal(picker.value(),'');
    assert.equal(calls,3);
});

test('Escape discards a delayed dialog badge without suppressing an item-field badge',()=>{
    let scan;
    const {window,mount,picker,reply}=setup(options=>{
        scan=options.scan;
        return {load(){},open(){},close(){}};
    });
    const open=()=>mount.querySelector('.seller-trigger').click();
    const escape=()=>mount.querySelector('dialog').dispatchEvent(
        new window.KeyboardEvent('keydown',{key:'Escape',cancelable:true,bubbles:true}));
    const second='PNSELL1-00000000-0000-4000-8000-000000000155';
    window.confirm=()=>true;
    open();
    scan(second);
    escape();
    reply('2');
    assert.equal(picker.value(),badge);
    picker.scan(second);
    assert.equal(picker.valid(),false);
    escape();
    assert.equal(picker.valid(),false);
    reply('2');
    assert.equal(picker.value(),second);
});

test('Classic keyboard search browses a large roster and cancels a delayed dialog scan',()=>{
    const extra=Array.from({length:18},(_,i)=>({id:'extra'+i,code:'C'+i,name:'Counter '+i}));
    const {window,mount,picker,reply}=setup(null,extra);
    const input=mount.querySelector('[role=combobox]');
    const open=()=>mount.querySelector('.seller-trigger').click();
    const type=value=>{
        input.value=value;
        input.dispatchEvent(new window.Event('input'));
    };
    const press=key=>input.dispatchEvent(new window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const rows=()=>mount.querySelectorAll('[role=option]');
    window.confirm=()=>true;
    open();
    assert.equal(rows().length,20);
    type('UnTeR 1');
    assert.equal(rows().length,9);
    press('ArrowDown');
    assert.equal(input.getAttribute('aria-activedescendant'),rows()[1].id);
    press('Enter');
    assert.equal(picker.value(),'C10');
    open();
    type('C17');
    press('Escape');
    assert.equal(picker.value(),'C10');
    open();
    type(badge);
    press('Enter');
    assert.equal(picker.value(),'!invalid');
    press('Escape');
    reply('1');
    assert.equal(picker.value(),'C10');
    assert.equal(picker.valid(),true);
});

test('roster pages keep exact codes and keyboard selection reachable in both directions',()=>{
    const extra=Array.from({length:300},(_,i)=>({id:'row'+i,code:'QA'+i,name:'Staff '+i}));
    const {window,mount,picker}=setup(null,extra);
    const input=mount.querySelector('[role=combobox]');
    const list=mount.querySelector('[role=listbox]');
    const selected=()=>window.document.getElementById(input.getAttribute('aria-activedescendant'));
    const open=()=>mount.querySelector('.seller-trigger').click();
    const press=key=>input.dispatchEvent(new window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    window.confirm=()=>true;
    open();
    assert.equal(list.childElementCount,32);
    assert.equal(selected().getAttribute('aria-setsize'),'302');
    for(let i=0;i<107;i++)press('ArrowDown');
    assert.equal(selected().getAttribute('aria-posinset'),'108');
    press('Enter');
    assert.equal(picker.value(),'QA105');
    open();
    assert.equal(list.childElementCount,32);
    for(let i=0;i<88;i++)press('ArrowUp');
    assert.equal(selected().getAttribute('aria-posinset'),'20');
    assert.equal(list.querySelectorAll('[aria-selected=true]').length,1);
    input.value='qa298';
    input.dispatchEvent(new window.Event('input'));
    assert.equal(list.childElementCount,1);
    press('Enter');
    assert.equal(picker.value(),'QA298');
    open();
    assert.equal(selected().getAttribute('aria-posinset'),'301');
    press('ArrowDown');
    press('ArrowDown');
    assert.equal(selected().getAttribute('aria-posinset'),'302');
    press('Escape');
    assert.equal(picker.value(),'QA298');
    assert.equal(list.childElementCount,0);
});
