import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function fixture() {
    const user = { userid:'one', branch_id_set:'a' };
    const values = new Map();
    const localStorage = { getItem: k=>values.get(k), setItem:(k,v)=>values.set(k,v) };
    const window = {};
    runInNewContext(readFileSync(new URL('../../static/script/js/core/till-keys.js',import.meta.url),'utf8'),
        { window, localStorage });
    const profile = window.createTillKeys(['F2','F9','F4','Alt+Y'],{get:k=>user[k]});
    return { profile, user, values, localStorage, scope:profile.profile() };
}

test('changing a till action preserves assignments outside Modern and across layouts', () => {
    const {profile,scope,values} = fixture();
    const other = { 'page:reports':'Alt+J', 'focus:sales:note':'F11', F9:'F10' };
    values.set(scope,JSON.stringify(other));
    for (const chord of ['F1','F2','F4','F9','F10','F11','Alt+J','Ctrl+L','Alt+/','Enter'])
        assert.equal(profile.save(scope,'Alt+Y',chord),false,chord);
    assert.equal(profile.save(scope,'Alt+Y','Alt+Ж'),true);
    assert.equal(profile.mapping().get('Alt+Y'),'Alt+Ж');
    assert.equal(profile.save(scope,'Alt+Y',null),true);
    assert.deepEqual(JSON.parse(values.get(scope)),other);
});

test('an open editor cannot save after account or branch changes or report a failed write as saved', () => {
    const {profile,user,scope,values,localStorage} = fixture();
    user.branch_id_set = 'b';
    assert.equal(profile.save(scope,'F9','F10'),false);
    user.branch_id_set = 'a';
    user.userid = 'two';
    assert.equal(profile.save(scope,'F9','F10'),false);
    user.userid = 'one';
    localStorage.setItem = () => { throw Error('Full'); };
    assert.equal(profile.save(scope,'F9','F10'),false);
    assert.equal(values.size,0);
});

test('international key capture preserves input composition and AltGraph', () => {
    const {profile} = fixture();
    assert.equal(profile.chord({key:'ж',altKey:true}),'Alt+Ж');
    assert.equal(profile.chord({key:'a',isComposing:true}),'');
    assert.equal(profile.chord({key:'a',getModifierState:k=>k==='AltGraph'}),'');
    assert.equal(profile.chord({key:'Dead'}),'');
});
