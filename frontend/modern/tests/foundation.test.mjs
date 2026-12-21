import test from 'node:test';
import assert from 'node:assert/strict';
import { navigation } from '../navigation.mjs';
import { layoutPreference, workspacePreference } from '../layout.mjs';

test('only the signed-in signup scope defaults to Modern, and explicit choices win',()=>{
    const data=new Map([['posnic.workspace.signup.v1',JSON.stringify(['U','S'])]]);
    const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
    const scope={shop:'S',user:'U',device:'D'};
    const choice=workspacePreference(storage,scope);
    assert.deepEqual(choice.read(),{modern:true,offer:false});
    for(const other of [{shop:'X'},{user:'Y'}])
        assert.deepEqual(workspacePreference(storage,{...scope,...other}).read(),{modern:false,offer:true});
    assert.deepEqual(layoutPreference(storage,scope).read(),{modern:false,offer:true});
    assert.equal(choice.choose('classic',()=>true),true);
    assert.deepEqual(choice.read(),{modern:false,offer:false});
    const second=workspacePreference(storage,{...scope,device:'other'});
    assert.equal(second.read().modern,true);
    second.choose('later',()=>true);
    assert.deepEqual(second.read(),{modern:false,offer:false});
    data.set('posnic.workspace.signup.v1','invalid');
    assert.deepEqual(workspacePreference(storage,{...scope,device:'third'}).read(),{modern:false,offer:true});
});

test('workspace is opt-in even after a checkout trial, local to one user, branch and device',()=>{
    const values=new Map([['posnic_theme_settings','custom']]);
    const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
    const scope={shop:'A',user:'B',device:'C'};
    layoutPreference(storage,scope).choose('modern',()=>true);
    const choice=workspacePreference(storage,scope);
    assert.equal(choice.read().modern,false);
    assert.equal(choice.choose('modern',()=>false),false);
    assert.equal(choice.choose('modern',()=>true),true);
    for(const key of Object.keys(scope))
        assert.equal(workspacePreference(storage,{...scope,[key]:'other'}).read().modern,false);
    assert.equal(workspacePreference(storage,scope).read().modern,true);
    assert.equal(choice.choose('classic',()=>true),true);
    assert.equal(layoutPreference(storage,scope).read().modern,true);
    assert.equal(values.get('posnic_theme_settings'),'custom');
    assert.equal(workspacePreference({getItem(){throw Error();}},scope).read().modern,false);
});

test('Classic is the default and layout never overwrites theme or another scope', () => {
    const values = new Map([['posnic_theme_settings', 'saved']]);
    const storage = { getItem: key => values.get(key) ?? null, setItem: (k,v) => values.set(k,v) };
    const scope = { shop:'a', user:'b', device:'c' };
    const choice = layoutPreference(storage, scope);
    assert.deepEqual(choice.read(), {modern:false, offer:true});
    assert.ok(choice.choose('later', () => true));
    assert.deepEqual(choice.read(), {modern:false, offer:false});
    assert.equal(choice.choose('modern', () => false), false);
    assert.ok(choice.choose('modern', () => true));
    for (const key of Object.keys(scope))
        assert.equal(layoutPreference(storage, {...scope, [key]:'other'}).read().modern, false);
    assert.equal(layoutPreference(storage, scope).read().modern, true);
    assert.equal(values.get('posnic_theme_settings'), 'saved');
    assert.ok(choice.choose('classic', () => true));
    assert.equal(choice.read().modern, false);
});

test('extension destinations register atomically and never load from search', () => {
    const nav = navigation(key => key, 'en');
    let loads = 0;
    const page = id => ({id, labelKey:id, route:'#/settings/' + id, descriptionKey:'Configure ' + id,
        aliases:['preferences'], group:'Settings', icon:'settings', order:1, scope:'branch',
        requires:[], eligible: ctx => ctx.owner, load:async () => ++loads});
    const owner = {owner:true};
    nav.register(Array.from({length:500}, (_,i) => page('module-' + i)));
    const start = performance.now();
    assert.equal(nav.search('preferences',owner).length,500);
    console.log('500 descriptor search ms', performance.now()-start);
    assert.equal(nav.search('',{owner:false}).length,0);
    assert.throws(() => nav.register([page('new'), page('module-1')]));
    assert.throws(() => nav.register([{...page('new'),requires:['unknown']}]));
    assert.throws(() => nav.register([{...page('new'),requires:['new']}]));
    assert.throws(() => nav.register([{...page('new'),descriptionKey:''}]));
    const unregister = nav.register([{...page('thermal'), requires:['module-1']}]);
    assert.equal(nav.search('thermal',owner).length,1);
    assert.equal(loads,0);
    assert.throws(() => nav.open('thermal',{owner:false}));
    unregister();
    assert.equal(nav.search('thermal',owner).length,0);
    assert.throws(() => nav.open('thermal',owner));
});
