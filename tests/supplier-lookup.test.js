'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function fixture(t, prefix) {
    const input = '#' + prefix + '_supplier_name';
    const id = '#' + prefix + '_supplier_id';
    const {window:w} = new JSDOM(`<input id="${input.slice(1)}"><input id="${id.slice(1)}" value="old">
        <input id="receiving_add_supplier_phone" value="old phone">`, {runScripts:'outside-only'});
    t.after(()=>w.close());
    const source = name=>fs.readFileSync('frontend/static/script/js/'+name,'utf8');
    w.eval(source('jquery.min.js'));
    w.eval(source('jQuery-Autocomplete.min.js'));
    const $=w.jQuery, field=$(input);
    const calls=[];
    w.PosnicPro={receivings:{},local:{get:()=>''},get(params,ok,fail){calls.push({params,ok,fail});}};
    const js=source('modules/js/receiving_add.js');
    w.eval(js.slice(js.indexOf('PosnicPro.receivings.supplierLookup ='),js.indexOf('/* Star rendering for the on-focus')));
    const selected=[];
    field.autocomplete({
        minChars:0, deferRequestBy:120, autoSelectFirst:true, triggerSelectOnValidInput:false,
        lookup:w.PosnicPro.receivings.supplierLookup(input),
        onSelect(row){selected.push(row.value);$(id).val(row.data.id);}
    });
    const ac=field.data('autocomplete');
    field[0].focus();
    const search=value=>{
        if(field.val()!==value)field.val(value).trigger('input');
        ac.onValueChange();
    };
    const reply=(index,name)=>calls[index].ok({suggestions:[{id:name,name}]});
    const key=which=>field.trigger($.Event('keydown',{which}));
    return {field,selected,search,reply,key,ac,calls,$,id};
}

for (const prefix of ['receiving_add','po']) {
    test(prefix+' cannot pick an old supplier while the new lookup is pending',t=>{
        const {field,selected,search,reply,key,ac,$,id}=fixture(t,prefix);
        search('');
        reply(0,'General Supplier');
        assert.equal(ac.visible,true);
        field.val('Practice').trigger('input');
        key(13);
        assert.deepEqual(selected,[]);
        assert.equal(field.val(),'Practice');
        assert.equal($(id).val(),'');
        if(prefix==='receiving_add')assert.equal($('#receiving_add_supplier_phone').val(),'');
        ac.onValueChange();
        reply(1,'Practice Mill');
        key(13);
        assert.deepEqual(selected,['Practice Mill']);
        assert.equal($(id).val(),'Practice Mill');
    });
    test(prefix+' preserves a valid choice until edited and clears busy state on failure',t=>{
        const {field,search,reply,key,ac,calls,$,id,selected}=fixture(t,prefix);
        search('First');
        reply(0,'First Mill');
        key(13);
        field[0].blur();
        assert.equal($(id).val(),'First Mill');
        field[0].focus();
        search('New');
        assert.equal($(id).val(),'');
        assert.equal(field.attr('aria-busy'),'true');
        calls[1].fail();
        assert.equal(field.attr('aria-busy'),undefined);
        assert.equal(ac.visible,false);
        assert.deepEqual(selected,['First Mill']);
    });
    test(prefix+' ignores out-of-order results and late callbacks after dismissal',t=>{
        const {field,search,reply,key,ac,calls}=fixture(t,prefix);
        search('');
        search('P');
        search('Pr');
        reply(2,'Practice Mill');
        reply(1,'Prior shop');
        calls[0].fail();
        assert.equal(ac.suggestions[0].value,'Practice Mill');
        search('Pra');
        key(27);
        reply(3,'Practice Mill');
        assert.equal(ac.visible,false);
        search('Pract');
        field[0].blur();
        reply(4,'Practice Mill');
        assert.equal(ac.visible,false);
    });
}
