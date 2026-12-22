'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/coupons.js'),'utf8');
const accepted = {type:'success',data:{code:'BAKE10',discount:4,currency:'₹'}};
function fixture(t) {
    const dom=new JSDOM(`
        <div id="sales_coupon_panel">
            <input id="sales_coupon_code" value="BAKE10"><button id="sales_coupon_apply"></button>
            <span id="sales_coupon_applied"></span><button id="sales_coupon_clear"></button>
            <div id="sales_coupon_status"></div>
        </div>
        <input id="sales_new_customer_id"><input id="grand_total" value="40">
        <div id="infobar-settings-sidebar-tender-details"></div>
    `);
    t.after(()=>dom.window.close());
    const $=require('jquery')(dom.window);
    const requests=[];
    const context={userid:'u',branch_id_set:'shop'};
    const app={local:{get:key=>context[key]},i18n:{t:(_,english)=>english},sales:{},
        post:(params,accept,fail)=>requests.push({params,accept,fail})};
    dom.window.PosnicPro=app;
    new Function('window','document','PosnicPro','$',source)(dom.window,dom.window.document,app,$);
    return {$,context,app,requests,coupons:app.coupons};
}

test('late coupon replies cannot modify another sale, outlet, user, customer, amount or tender', t=>{
    const changes=[
        ({coupons})=>coupons.tillClear(),
        ({context})=>{context.branch_id_set='branch2';},
        ({context})=>{context.userid='user2';},
        ({$})=>$('#sales_new_customer_id').val('new'),
        ({$})=>$('#grand_total').val('41'),
        ({$})=>$('#infobar-settings-sidebar-tender-details').addClass('sidebarview'),
        ({app})=>{app.sales.submissionInProgress=true;},
        ({$})=>$('#sales_coupon_code').val('OTHER').trigger('input')
    ];
    for (const change of changes) {
        const f=fixture(t);
        f.coupons.tillApply();
        change(f);
        f.requests[0].accept(accepted);
        assert.equal(f.coupons.codeForPayload(),'',String(change));
        assert.equal(f.$('#sales_coupon_apply').attr('aria-disabled'),undefined);
    }
});

test('duplicate checks are coalesced and an old rejection cannot overwrite a newer application', t=>{
    const {$,coupons,requests}=fixture(t);
    coupons.tillApply();
    coupons.tillApply();
    assert.equal(requests.length,1);
    assert.equal($('#sales_coupon_panel').attr('aria-busy'),'true');
    $('#sales_coupon_code').val('RETRY').trigger('input');
    coupons.tillApply();
    requests[1].accept({type:'success',data:{code:'RETRY',discount:5}});
    requests[0].accept({type:'error',message:'invalid'});
    assert.equal(coupons.codeForPayload(),'RETRY');
    assert.equal($('#sales_coupon_status').text(),'');
    assert.equal($('#sales_coupon_discount').text(),'5');
});

test('network interruption and empty input permit correction without a redemption', t=>{
    const {$,coupons,requests}=fixture(t);
    $('#sales_coupon_code').val(' ').trigger('input');
    coupons.tillApply();
    assert.equal(requests.length,0);
    assert.equal($('#sales_coupon_code').attr('aria-invalid'),'true');
    $('#sales_coupon_code').val('BAKE10').trigger('input');
    coupons.tillApply();
    requests[0].fail();
    assert.equal(coupons.codeForPayload(),'');
    assert.equal($('#sales_coupon_apply').attr('aria-disabled'),undefined);
    coupons.tillApply();
    requests[1].accept(accepted);
    assert.equal(coupons.codeForPayload(),'BAKE10');
    assert.equal($('#sales_coupon_code').attr('aria-invalid'),undefined);
});
