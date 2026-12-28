const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { blockAt } = require('./helpers/source-lookup');
const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
function setup(role, enabled) {
    const dom = new JSDOM('<div id="sales_doc"></div><div class="removeText"></div>', {runScripts:'outside-only'});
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

test('history refresh handles first and last sales, late responses and branch changes without legacy filters', () => {
    const script = fs.readFileSync('frontend/static/script/js/modules/js/sales_view.js','utf8');
    const {dom,w} = setup('super_admin','true');
    try {
        let branch = 'A', refreshes = 0;
        const requests = [];
        const P = w.PosnicPro;
        w.location.hash = '#/sales';
        Object.defineProperty(w.document, 'hidden', {value:false});
        P.local.get = () => branch;
        P.userACL = {sales:{write:true}};
        P.get = (_, cb) => requests.push(id => cb({type:'success',data:{sales_document_id:id}}));
        P.sales.loadHistory = () => refreshes++;
        w.eval(script.slice(script.indexOf('let lastSalesId;'),script.indexOf('// Auto-refresh for KOT'))+
            ';window.checkHistory = checkNewSaleAndRefresh;');
        const read = () => { w.checkHistory(); return requests.shift(); };
        const push = () => w.checkHistory({type:'change', entity:'sales'});
        push(); // the first change before any poll
        push(); // same-ID correction, no newest-ID request needed
        assert.equal(refreshes,2);
        assert.equal(requests.length,0);
        read()(null);
        read()('first');
        read()('first');
        assert.equal(refreshes,4);
        const late = read();
        read()(null);
        late('stale');
        assert.equal(refreshes,5);
        const oldBranch = read();
        branch = 'B';
        oldBranch('wrong');
        read()('second');
        w.location.hash = '#/sales/second';
        read()('third');
        assert.equal(refreshes,6);
        w.location.hash = '#/sales';
        read()('third');
        assert.equal(refreshes,7);
        const superseded = read();
        push();
        superseded('stale');
        assert.equal(refreshes,8);
    } finally { dom.window.close(); }
});
