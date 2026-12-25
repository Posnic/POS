'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
const checkout = source.slice(source.indexOf('PosnicPro.sales.guardDiscountApproval = function'),
    source.indexOf('    sendSms: function', source.indexOf('PosnicPro.sales.guardDiscountApproval = function')));

test('checkout never puts an overlay above manager approval or removes unrelated loaders', () => {
    assert.equal(checkout.includes('loadingSpinner'), false);
    const business = fs.readFileSync('frontend/static/script/js/modules/js/business-approval.js', 'utf8');
    assert.equal(business.includes("$('.loadingSpinner').remove()"), false);
});

test('only a journaled sale marks Save busy, and either response clears it before rendering', () => {
    const begin = checkout.indexOf("var savingButton =");
    assert.ok(begin > checkout.indexOf('submissionJournal().save('));
    const submit = checkout.slice(begin, checkout.lastIndexOf('            });'));
    for (const failure of [false, true]) {
        const attrs = {};
        const button = {
            attr(key, value) { attrs[key] = value; return this; },
            removeAttr(key) { delete attrs[key]; }
        };
        const PosnicPro = {
            sales: {},
            businessApproval: { failed() { return true; } },
            post(params, success, error) {
                assert.equal(attrs['aria-busy'], 'true');
                if (failure) error({});
                else success({ type: 'error' });
            }
        };
        vm.runInNewContext(submit, {
            PosnicPro, params: {},
            $: selector => { assert.equal(selector, '#save_btn'); return button; }
        });
        assert.equal(attrs['aria-busy'], undefined);
    }
});

test('an interrupted checkout keeps the translated warning beside Save for this order only', () => {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<main><div class="cancel-save-hide-show"><button id="save_btn">Save</button></div></main>');
    const { document } = dom.window;
    const button = document.getElementById('save_btn');
    const submit = checkout.slice(checkout.indexOf('var savingButton ='), checkout.lastIndexOf('            });'));
    const savedSubmission = { id: 'order-1' };
    const PosnicPro = { i18n: { say: msg => 'Translated ' + msg } };
    const control = { 0: button, attr() { return this; }, removeAttr() {}, prop() {}, removeClass() {} };
    const $ = Object.assign(() => control, { each() {} });
    const context = vm.createContext({ PosnicPro, $, document, params: {}, savedSubmission });
    vm.runInContext(source.slice(0, source.indexOf('    SaleDenomination:')) + '};', context);
    PosnicPro.sales._orderRequestId = savedSubmission.id;
    PosnicPro.sales.submissionJournal = () => ({ reject: () => false });
    PosnicPro.post = (params, success, failure) => failure({
        status: 503, responseJSON: { type: 'error', message: 'Bill saved <b>once</b>' }
    });
    button.focus();
    for (let retry = 0; retry < 2; retry++) {
        vm.runInContext(submit, context);
        const messages = document.querySelectorAll('main > [role="alert"]');
        assert.equal(messages.length, 1);
        assert.equal(messages[0].nextElementSibling, button.parentNode);
        assert.equal(messages[0].textContent, 'Translated Bill saved <b>once</b>');
        assert.equal(messages[0].children.length, 0);
        assert.equal(document.activeElement, button);
        assert.equal(PosnicPro.sales.orderRequestId(), savedSubmission.id);
    }
    PosnicPro.sales.resetOrderRequest();
    assert.equal(document.querySelector('[role="alert"]'), null);
    PosnicPro.sales._orderRequestId = 'order-2';
    vm.runInContext(submit, context);
    assert.equal(document.querySelector('[role="alert"]'), null);
    dom.window.close();
});
