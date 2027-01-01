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
