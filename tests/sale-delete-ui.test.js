const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { blockAt } = require('./helpers/source-lookup');
const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
function setup(role, enabled) {
    const dom = new JSDOM('<div id="sales_doc"></div><div class="removeText"></div>', {url:'https://test.invalid/dashboard.html',runScripts:'outside-only'});
    const w = dom.window, $ = w.$ = w.jQuery = require('jquery')(w);
    const calls = [];
    w.PosnicPro = { authority: require('./helpers/ui-authority'),i18n:{t:(_k,v)=>v},local:{get:k=>k==='usertype'?role:k==='allow_sale_hard_delete'?enabled:''},
        restaurantSaleDetails:{render:()=>''},sales:{buildSaleSheet:()=>''},
        alert:()=>{},deleteTableRowData:(id,type)=>calls.push({id,type}),deleteConfirmation:false};
    for (const method of ['renderSaleDoc','showDelete']) {
        const fn = blockAt(source, '    '+method+': function (');
        w.eval('PosnicPro.sales.'+method+' = '+fn.slice(fn.indexOf('function')));
    }
    return {dom,w,$,calls};
}
test('super admin sees Delete sale below Return items and gets the stock warning before confirmation',()=>{
    const h=setup('super_admin','true');
    try {
        h.w.PosnicPro.sales.renderSaleDoc({_id:'bill',sales_id:'S-1',payment_status:'Paid'});
        const actions=h.$('#sales_doc .dropdown-item').map((_,e)=>h.$(e).text()).get();
        assert.equal(actions[actions.indexOf('Return items')+1],'Delete sale');
        h.w.PosnicPro.sales.showDelete('bill');
        assert.deepEqual(h.calls,[{id:'bill',type:'sales'}]);
        assert.match(h.$('.removeText').text(),/Recycle Bin.*Stock will be added back.*Untracked items are not changed/);
        assert.equal(h.w.PosnicPro.deleteConfirmation,false);
    } finally {h.dom.window.close();}
});
test('disabled deletion and non-super-admin roles expose no delete action',()=>{
    for (const [role,enabled] of [['super_admin','false'],['admin','true'],['normal','true']]) {
        const h=setup(role,enabled);
        try {
            h.w.PosnicPro.sales.renderSaleDoc({_id:'bill',sales_id:'S-1',payment_status:'Paid'});
            assert.doesNotMatch(h.$('#sales_doc').text(),/Delete sale/);
            h.w.PosnicPro.sales.showDelete('bill');
            assert.equal(h.calls.length,0);
        } finally {h.dom.window.close();}
    }
});

test('confirmation belongs to one branch and selection, including delayed approval and failed requests', () => {
    const {dom,w} = setup('super_admin','true');
    try {
        const core = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
        const P = w.PosnicPro, requests = [], approvals = [];
        let branch = 'A';
        w.$.fn.modal = function () {return this;};
        P.local.get = () => branch;
        P.posCan = () => false;
        P.requireManagerApproval = (_action, _context, next) => approvals.push(next);
        P.delete = params => requests.push(JSON.parse(params.data)); // no success callback on HTTP failure
        for (const name of ['deleteTableRowData','deleteTableSelectedRowData','deleteConfirmed']) {
            const fn = blockAt(core, '    '+name+': function (');
            w.eval('PosnicPro.'+name+' = '+fn.slice(fn.indexOf('function')));
        }
        P.deleteConfirmation = true; // unrelated legacy dialog
        P.deleteTableRowData('bill','sales');
        assert.equal(requests.length,0);
        P.deleteConfirmed();
        P.deleteConfirmed();
        assert.equal(approvals.length,1);
        P.deleteTableRowData('other','sales');
        approvals.shift()({approval_token:'expired'});
        assert.equal(requests.length,0);
        P.deleteConfirmed();
        branch = 'B';
        approvals.shift()({approval_token:'wrong-branch'});
        assert.equal(requests.length,0);
        const selection = ['first','second'];
        P.deleteTableSelectedRowData(selection,'sales');
        selection.push('third');
        P.deleteConfirmed();
        const approve = approvals.shift();
        approve({approval_token:'single-use'});
        approve({approval_token:'duplicate'});
        P.deleteTableRowData('last','customers');
        assert.deepEqual(requests,[{data:['first','second'],approval_token:'single-use'}]);
        P.deleteConfirmed();
        assert.deepEqual(requests[1],{data:['last']});
    } finally { dom.window.close(); }
});

test('live changes, fallback and reconnect refresh only visible history with read permission', () => {
    const script = fs.readFileSync('frontend/static/script/js/modules/js/sales_view.js','utf8');
    const {dom,w} = setup('super_admin','true');
    try {
        const P = w.PosnicPro;
        const timers = [];
        let hidden = false, pushes, refreshes = 0;
        w.location.hash = '#/sales';
        Object.defineProperty(w.document, 'hidden', {get:() => hidden});
        P.userACL = {sales:{read:true,write:false}};
        P.realtime = {connected:true, on:(name, fn) => {assert.equal(name,'sales'); pushes=fn;}};
        P.sales.loadHistory = (page, resume, background) => {
            assert.equal(page,undefined);
            assert.equal(background,true);
            refreshes++;
        };
        w.setInterval = (fn, ms) => {assert.equal(ms,30000); timers.push(fn);};
        w.eval(script.slice(script.indexOf('function refreshVisibleSalesHistory()'),
            script.indexOf('// Auto-refresh toggle init (KOT History)')));
        const poll = () => timers.forEach(fn => fn());
        const restored = () => w.document.dispatchEvent(new w.Event('posnic:realtime-restored'));
        pushes();
        pushes();
        poll();
        assert.equal(refreshes,2);
        P.realtime.connected = false;
        poll();
        poll();
        assert.equal(refreshes,4);
        P.realtime.connected = true;
        restored();
        assert.equal(refreshes,5);
        hidden = true;
        restored();
        pushes();
        assert.equal(refreshes,5);
        hidden = false;
        w.document.dispatchEvent(new w.Event('visibilitychange'));
        assert.equal(refreshes,6);
        P.sales._openDocId = 'first';
        restored();
        P.sales._openDocId = null;
        w.location.hash = '#/sales/new';
        restored();
        w.location.hash = '#/sales';
        P.userACL.sales = {read:false,write:true};
        P.realtime.connected = false;
        poll();
        pushes();
        restored();
        assert.equal(refreshes,6);
    } finally {dom.window.close();}
});

test('the shared stream signals recovery once per gap and never on first connection', () => {
    const {dom,w} = setup('super_admin','true');
    try {
        const core=fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
        const stream=blockAt(core,'    realtime: {');
        w.EventSource=class extends w.EventTarget {};
        w.eval('PosnicPro.realtime = '+stream.slice(stream.indexOf('{')));
        let count=0;
        w.document.addEventListener('posnic:realtime-restored',()=>count++);
        w.PosnicPro.realtime.start();
        const source=w.PosnicPro.realtime._source;
        source.onopen();
        assert.equal(count,0);
        source.onerror();
        source.onerror();
        assert.equal(w.PosnicPro.realtime.connected,false);
        source.onopen();
        source.onopen();
        assert.equal(count,1);
        assert.equal(w.PosnicPro.realtime.connected,true);
    } finally {dom.window.close();}
});
