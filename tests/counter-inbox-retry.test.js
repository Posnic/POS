'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const folder = path.join(__dirname, '../frontend/static/script/js');
const source = fs.readFileSync(path.join(folder, 'core/PosnicPro.js'), 'utf8');
const start = source.indexOf('var counterBox =');
const end = source.indexOf("            $dd.on('shown.bs.dropdown'", start);

function inbox(t) {
  assert.ok(start > 0 && end > start);
  const dom = new JSDOM('<div id="bell"><div id="bell_feed_list"></div></div>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(folder, 'jquery.min.js'), 'utf8'));
  const $ = w.jQuery;
  const calls = [];
  const feed = { _badge() {} };
  w.PosnicPro = {
    counterInboxEnabled: true, bellFeed: feed,
    i18n: { t(key, fallback) { return fallback; } },
    get(args, ok, fail) { calls.push({ args, ok, fail }); },
    request(args, ok, fail) { calls.push({ args, ok, fail }); },
  };
  const input = {};
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (name, handler, options) => {
    if (name === 'keydown' || name === 'click') input[name] = handler;
    return listen(name, handler, options);
  };
  w.Function('$dd', source.slice(start, end))($('#bell'));
  $('#bell').trigger('shown.bs.dropdown');
  const answer = (index, text, session = 'till-a', next = null) => calls[index].ok({
    data: { session, next, messages: [{ id: text, text, createdAt: Date.now() }] },
  });
  return { $, calls, answer, feed, input, w };
}

test('retry an interrupted older page once without losing the current page', t => {
  const { $, calls, answer } = inbox(t);
  answer(0, 'Current', 'till-a', 'cursor');
  $('button:contains("Load more")').trigger('click');
  calls[1].fail({ status: 503 });
  assert.equal($('section p').text(), 'Current');
  const retry = $('button:contains("Retry")');
  assert.equal(retry.length, 1);
  retry.trigger('click').trigger('click');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].args.data.before, 'cursor');
  assert.equal(calls[2].args.data.session, 'till-a');
  answer(2, 'Earlier');
  assert.deepEqual(Array.from($('section p')).map(p => p.textContent), ['Current', 'Earlier']);
  assert.equal($('button:contains("Retry")').length, 0);
});

test('a temporary first page failure has a retry, and dismissal ignores late results', t => {
  const { $, calls, answer } = inbox(t);
  calls[0].fail({ status: 0 });
  assert.equal($('section').prop('hidden'), false);
  $('button:contains("Retry")').trigger('click');
  assert.equal(calls.length, 2);
  $('#bell').trigger('hidden.bs.dropdown');
  answer(1, 'Late');
  assert.equal($('section').prop('hidden'), true);
  assert.equal($('section').text(), '');
});

for (const change of [401, 403, 404, 'switch', 'reset']) {
  test('counter history clears after ' + change, t => {
    const { $, calls, answer, feed } = inbox(t);
    answer(0, 'Current', 'till-a', 'cursor');
    $('button:contains("Load more")').trigger('click');
    if (change === 'switch') answer(1, 'Other', 'till-b');
    else if (change === 'reset') {
      feed.checkCounters(true);
      calls[1].fail({ status: 503 });
    } else calls[1].fail({ status: change });
    assert.equal($('section').prop('hidden'), true);
    assert.equal($('section').text(), '');
  });
}

test('a temporary badge failure preserves the open inbox', t => {
  const { $, calls, answer, feed } = inbox(t);
  answer(0, 'Current');
  feed.checkCounters(false);
  calls[1].fail({ status: 503 });
  assert.equal($('section p').text(), 'Current');
});

for (const status of [401, 403, 404]) {
  test('dismiss the inbox when a response is denied with ' + status, t => {
    const { $, calls, answer } = inbox(t);
    answer(0, 'Current');
    $('button:contains("Acknowledge")').trigger('click');
    calls[1].fail({ status });
    assert.equal($('section').text(), '');
    assert.equal($('section').prop('hidden'), true);
  });
}

test('a late denied response cannot clear a replacement cashier inbox', t => {
  const { $, calls, answer, feed } = inbox(t);
  answer(0, 'Old');
  $('button:contains("Close")').trigger('click');
  feed.checkCounters(true);
  calls[2].ok({ data: { session: 'till-b', pending: 1 } });
  $('#bell').trigger('shown.bs.dropdown');
  answer(3, 'Replacement', 'till-b');
  calls[1].fail({ status: 403 });
  assert.equal($('section p').text(), 'Replacement');
});

test('denial also discards results while a page load is pending', t => {
  const { $, calls, answer } = inbox(t);
  answer(0, 'Old', 'till-a', 'older');
  $('button:contains("Close")').trigger('click');
  $('button:contains("Load more")').trigger('click');
  calls[1].fail({ status: 403 });
  answer(2, 'Old page');
  assert.equal($('section').text(), '');
});

test('closing the menu before a recorded response still refreshes the badge', t => {
  const { $, calls, answer, feed } = inbox(t);
  answer(0, 'Current');
  feed._counterCount = 1;
  $('button:contains("Close")').trigger('click');
  $('#bell').trigger('hidden.bs.dropdown');
  calls[1].ok({ data: { recorded: true } });
  assert.equal(calls[2].args.data.pending, '1');
  calls[2].ok({ data: { session: 'till-a', pending: 0 } });
  assert.equal(feed._counterCount, 0);
  assert.equal($('section').text(), '');
});

test('counter activity shares the request throttle and skips hidden or disabled tills', t => {
  const { $, calls, input, w, answer, feed } = inbox(t);
  answer(0, 'Current');
  $('#bell').trigger('hidden.bs.dropdown');
  const event = { isTrusted: true, target: w.document.body };
  let now = 100000;
  w.Date.now = () => now;
  input.keydown({ ...event, repeat: true });
  input.click({ ...event, isTrusted: false });
  input.click({ ...event, target: $('#bell')[0] });
  Object.defineProperty(w.document, 'hidden', { configurable: true, value: true });
  input.keydown(event);
  Object.defineProperty(w.document, 'hidden', { value: false });
  w.PosnicPro.counterInboxEnabled = false;
  input.click(event);
  assert.equal(calls.length, 1);
  w.PosnicPro.counterInboxEnabled = true;
  input.keydown(event);
  assert.equal(calls.length, 2);
  assert.deepEqual({ ...calls[1].args.data }, { pending: '1' });
  calls[1].ok({ data: { session: 'till-a', pending: 2 } });
  assert.equal(feed._counterCount, 2);
  now += 29999;
  feed.checkCounters(false);
  input.click(event);
  assert.equal(calls.length, 2);
  now++;
  input.click(event);
  assert.equal(calls.length, 3);
  assert.deepEqual({ ...calls[2].args.data }, { pending: '1' });
  calls[2].fail({ status: 403 });
  assert.equal(feed._counterCount, 0);
});

test('a visible inbox replaces only the empty activity hint and distinguishes reply actions', t => {
  const { $, answer, w } = inbox(t);
  const css = fs.readFileSync(path.join(folder, '../../style/css/custom.css'), 'utf8');
  const rule = css.match(/\.counter-inbox:not\(\[hidden\]\)[^}]+}/);
  assert.ok(rule);
  $('<style>').text(rule[0]).appendTo('head');
  const hint = $('<div class="bellfeed-empty">').appendTo('#bell_feed_list')[0];
  const activity = $('<div class="bellfeed-item">').appendTo('#bell_feed_list')[0];
  assert.notEqual(w.getComputedStyle(hint).display, 'none');
  answer(0, 'Restock paper');
  assert.equal(w.getComputedStyle(hint).display, 'none');
  assert.notEqual(w.getComputedStyle(activity).display, 'none');
  assert.equal($('.counter-inbox button.counter-acknowledge').text(), 'Acknowledge');
  assert.equal($('.counter-inbox button.counter-close').text(), 'Close');
});

test('a busy till previews three notes and keeps older pages and actions available', t => {
  const { $, calls, w } = inbox(t);
  const now = Date.now();
  const messages = Array.from({length: 12}, (_, i) => ({
    id: String(i), text: 'Note ' + i, createdAt: now - i * 1000,
  }));
  calls[0].ok({data: {session: 'north', messages, asOf: now, next: 'earlier'}});
  assert.equal($('.counter-note:not([hidden])').length, 3);
  assert.equal($('.counter-note[hidden]').length, 9);
  assert.equal($('.counter-note:first time').attr('title'), new Date(now).toLocaleString());
  assert.equal($('.counter-note:first time').text(), new Date(now).toLocaleString(undefined, {hour:'numeric', minute:'2-digit'}));
  assert.equal(calls.length, 1);
  $('.counter-more')[0].click();
  assert.equal(w.document.activeElement, $('.counter-note')[3]);
  assert.equal($('.counter-note:not([hidden])').length, 12);
  assert.equal(calls.length, 1);
  $('button:contains("Load more")').trigger('click');
  assert.equal(calls[1].args.data.before, 'earlier');
  assert.equal(calls[1].args.data.session, 'north');
  calls[1].ok({data:{session:'north',messages:[{id:'last',text:'Last note',createdAt:now}]}});
  assert.equal($('.counter-note:not([hidden])').length, 13);
  $('.counter-note:last .counter-close')[0].click();
  assert.deepEqual(JSON.parse(calls[2].args.data), {id:'last', session:'north', action:'close'});
  calls[2].ok({data:{recorded:true}});
  assert.equal($('.counter-note:last small').text(), 'Closed');
  assert.equal($('.counter-note:last button').length, 0);
  assert.equal($('.counter-note:last').hasClass('is-new'), false);
});

test('opening and dismissing the preview never submits a reply', t => {
  const { $, calls } = inbox(t);
  calls[0].ok({data:{session:'north',messages:Array.from({length:4}, (_,i)=>({
    id:String(i),text:'<b>Note</b>',createdAt:Date.now(),
  }))}});
  assert.equal($('.counter-note b').length,0);
  $('#bell').trigger('hidden.bs.dropdown');
  assert.equal(calls.length,1);
  assert.equal($('.counter-note').length,0);
});

test('keyboard paging keeps focus through retry without taking it back from checkout', t => {
  const { $, calls, answer, w } = inbox(t);
  answer(0,'Current','till-a','first');
  const active=()=>w.document.activeElement;
  function press() {
    const button=$('section > button')[0];
    button.focus();
    button.click();
  }
  press();
  calls[1].fail({status:503});
  assert.equal(active().textContent,'Retry');
  press();
  answer(2,'Older','till-a','second');
  assert.equal(active(),$('.counter-note')[1]);
  press();
  const scanner=$('<input>').appendTo('body')[0];
  scanner.focus();
  answer(3,'Oldest');
  assert.equal(active(),scanner);
});
test('New keeps the register and filter through retry, pagination and a return to All', t => {
  const { $, calls } = inbox(t);
  const show = (index, messages, next = null) => calls[index].ok({data:{
    canFilter:true,session:'shift',next,
    messages:messages.map(text=>({id:text,text,createdAt:Date.now()})),
  }});
  show(0,['First']);
  const press = label => $('button').filter((_,b)=>b.textContent===label)[0].click();
  press('New');
  calls[1].fail({status:503});
  press('Retry');
  assert.deepEqual({...calls[2].args.data},{session:'shift',unanswered:'1'});
  show(2,['Unread'],'cursor');
  press('Load more');
  assert.deepEqual({...calls[3].args.data},{session:'shift',unanswered:'1',before:'cursor'});
  show(3,['Earlier']);
  assert.equal($('.counter-note').length,2);
  press('All');
  assert.deepEqual({...calls[4].args.data},{session:'shift'});
  show(4,['First']);
  press('New');
  show(5,[]);
  assert.equal($('.counter-note').length,0);
  assert.equal($('.counter-filters [aria-pressed=true]').text(),'New');
  press('All');
  show(6,['First']);
  assert.equal($('.counter-note p').text(),'First');
  assert.equal(calls.length,7);
});

test('an older server or a replacement shift cannot supply a filtered page', t => {
  const { $, calls, answer } = inbox(t);
  answer(0,'Legacy');
  assert.equal($('.counter-filters').length,0);
  for (const [shift,canFilter] of [['old',false],['new',true]]) {
    $('#bell').trigger('hidden.bs.dropdown').trigger('shown.bs.dropdown');
    calls.at(-1).ok({data:{session:'old',canFilter:true,messages:[{text:'Current'}]}});
    $('.counter-filters button:last')[0].click();
    calls.at(-1).ok({data:{session:shift,canFilter,messages:[{text:'Unconfirmed'}]}});
    assert.equal($('section').text(),'');
  }
});

test('only revealed counter rows confirm delivery and an interrupted receipt never replies', t => {
  const { $, calls } = inbox(t);
  const messages = Array.from({ length: 6 }, (_, index) => ({
    text: 'Memo ' + index, id: String(index), createdAt: Date.now(), confirmDelivery: index !== 1,
  }));
  calls[0].ok({ data: { session: 'shift', messages } });
  const payload = i => JSON.parse(calls[i].args.data);
  assert.deepEqual(payload(1), { session: 'shift', action: 'deliver', ids: ['0', '2'] });
  calls[1].fail({ status: 503 });
  assert.equal($('.counter-note.is-new').length, 6);
  $('button:contains("Load more")').trigger('click');
  assert.deepEqual(payload(2).ids, ['3', '4', '5']);
  calls[2].fail({ status: 403 });
  assert.equal($('.counter-note').length, 0);
});
