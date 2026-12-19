import test from 'node:test';
import assert from 'node:assert/strict';
import { navigation } from '../navigation.mjs';
import { layoutPreference } from '../layout.mjs';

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
