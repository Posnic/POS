'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');

function setup(t,saved){
    const dom=new JSDOM(fs.readFileSync('frontend/modules/kothistory.html','utf8'),{
        url:'https://test.invalid/dashboard.html#/kothistory',runScripts:'outside-only'
    });
    t.after(()=>dom.window.close());
    const w=dom.window;
    const read=file=>fs.readFileSync('frontend/static/script/js/'+file,'utf8');
    w.eval(read('jquery.min.js'));
    w.eval(read('plugins/select2/select2.min.js'));
    const $=w.jQuery;
    $.fn.toolbar=function(){return this;};
    const pending=[];
    const local={branch_id_set:'a',userid:'u',table_options:'enable'};
    if(saved)w.localStorage.setItem('kothistory_table_filter',saved);
    w.PosnicPro={local:{get:k=>local[k]},i18n:{t:(_,text)=>text},appendViewDataTableBody(){},
        setSelectedCheckbox(){},ACLForModule(){},convertDate:s=>s,renderNoRecords(){},
        get:({data},done,fail)=>pending.push({data,fail,done})};
    w.eval(read('modules/js/kothistory.js'));
    const history=w.PosnicPro.kothistory;
    const records=Array.from({length:1001},(_,i)=>({_id:String(i),table_number:i===1000?'Patio 42':String(1+i%16),
        sales_id:'QA-'+i,dine_type:'Dine-in',person_count:2,string_date:'2026-12-27'}));
    function reply(request=pending.shift()){
        const {page,limit,table_number:table}=request.data;
        const all=table?records.filter(row=>row.table_number===table):records;
        const start=(page-1)*limit;
        request.done({type:'success',data:{list:all.slice(start,start+limit),total:all.length,
            kitchenTables:[...new Set(records.map(row=>row.table_number))]}});
    }
    history.kothistoryTable();
    return {w,$,pending,local,history,reply,records};
}

test('same-table tickets show recorded quantities and totals without extra lookups or restricted amounts',t=>{
    const {w,$,records,pending,reply,history}=setup(t);
    const P=w.PosnicPro;
    P.kot={tableFormat:row=>({quantity:q=>String(q),money:v=>row.currencyCode+' '+Number(v).toFixed(row.currencyDigits)})};
    Object.assign(records[0],{table_number:'42',table_quantity:1.5,sales_total:8.125,currencyCode:'KWD',currencyDigits:3});
    Object.assign(records[1],{table_number:'42',table_quantity:0,sales_total:0,currencyCode:'JPY',currencyDigits:0});
    Object.assign(records[2],{table_quantity:null,sales_total:''});
    reply();
    const summary=i=>$('#view_kothistory tbody [data-ticket-summary]').eq(i).text();
    assert.equal(summary(0),'1.5 · KWD 8.125');
    assert.equal(summary(1),'0 · JPY 0');
    assert.equal(summary(2),'— · —');
    assert.equal(pending.length,0);
    P.aclLoaded=()=>true;
    P.checkAccess=()=>false;
    history.kothistoryTable();reply();
    assert.equal(summary(0),'');
    assert.equal($('#view_kothistory [data-ticket-tools] button').length,0);
});

test('KOT table choices and saved filters reach a ticket beyond the first thousand',t=>{
    const {$,pending,reply,history}=setup(t,'Patio 42');
    assert.equal(pending[0].data.table_number,undefined);
    reply();
    assert.equal(pending[0].data.table_number,'Patio 42');
    reply();
    assert.equal($('#view_kothistory').data('total'),1);
    assert.equal($('#view_kothistory tbody tr').length,1);
    assert.equal($('#view_kothistory tbody .sale_id').first().text(),'QA-1000');
    const select=$('#kot-history-table');
    assert.equal(select.find(':selected').text(),'Patio 42');
    assert.equal($('[data-page=next]').prop('hidden'),true);
    assert.equal($('[data-page=previous]').prop('hidden'),true);
    select.val('').trigger('change');
    reply();
    assert.equal($('#view_kothistory tbody tr').length,50);
    assert.equal($('#view_kothistory').data('total'),1001);
    assert.equal($('[data-page=next]').prop('hidden'),false);
    history.kothistoryTable(20);
    reply();
    $('[data-page=next]').trigger('click');
    assert.equal(pending[0].data.page,21);
    reply();
    assert.equal($('#view_kothistory tbody td').first().text(),'1001');
    assert.equal($('[data-page=next]').prop('disabled'),true);
    select.select2('open');
    assert.equal($('.select2-results__option').length,18);
    const input=$('.select2-container--open input');
    input.val('tIo 4').trigger('input');
    input.trigger($.Event('keydown',{which:13}));
    assert.equal(pending[0].data.table_number,'Patio 42');
    assert.equal(pending[0].data.page,1);
    reply();
    assert.equal($('#view_kothistory tbody tr').length,1);
});

test('KOT ignores responses after changing branch and retries safely',t=>{
    const {$,pending,local,history,reply,records}=setup(t);
    const old=pending.shift();
    local.branch_id_set='b';
    history.kothistoryTable();
    assert.equal(pending[0].data.branch,'b');
    pending.shift().fail();
    assert.equal($('[data-page=retry]').prop('hidden'),false);
    $('[data-page=retry]').click();
    const current=pending.shift();
    reply(old);
    assert.equal($('#view_kothistory tbody tr').length,0);
    records.splice(1);
    reply(current);
    assert.equal($('#view_kothistory tbody tr').length,1);
    assert.equal($('#kot-history-table').prop('disabled'),false);
});

test('KOT never sends an unrelated legacy table name or requires tables for plain history',t=>{
    const {$,pending,local,history,reply,records}=setup(t,'Old outlet');
    assert.equal(pending[0].data.table_number,undefined);
    records[0].table_number='席 "A" & B';
    reply();
    assert.equal(pending.length,0);
    assert.equal($('#kot-history-table').val(),'');
    assert.equal($('#view_kothistory tr[data-table-number]').first().attr('data-table-number'),records[0].table_number);
    assert.equal($('#view_kothistory .table-number-hide span').first().text(),records[0].table_number);
    local.table_options='disable';
    history.kothistoryTable();
    const request=pending.shift();
    assert.equal(request.data.kot_tables,undefined);
    assert.equal(request.data.table_number,undefined);
    request.done({type:'success',data:{list:records.slice(0,1),total:1}});
    assert.equal($('#view_kothistory tbody tr').length,1);
    assert.equal($('[data-table-choice]').css('display'),'none');
});

test('a background refresh waits for a table search and stays on the selected page',async t=>{
    const {$,pending,history,reply}=setup(t);
    reply();
    $('[data-page=next]').click();
    reply();
    const select=$('#kot-history-table');
    select.select2('open');
    history.refreshVisible();
    history.refreshVisible();
    assert.equal(pending.length,0);
    select.select2('close');
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(pending.length,1);
    assert.equal(pending[0].data.page,2);
    reply();
    assert.equal($('#view_kothistory tbody td').first().text(),'51');
});

test('clear a missing table even after a failed refresh, preserving other filters and focus',t=>{
    const {$,pending,history,reply,records}=setup(t);
    reply();
    const clear=$('[data-clear-table]');
    assert.equal(clear.prop('hidden'),true);
    $('#view_kothistory').data('filters',{sales_id:'QA'});
    $('#kot-history-table').val('Patio 42').trigger('change');
    records.pop();
    reply();
    assert.equal($('#view_kothistory').data('total'),0);
    assert.equal(clear.prop('hidden'),false);
    history.refreshVisible();
    pending.shift().fail();
    assert.equal(clear.prop('disabled'),false);
    clear.click();
    assert.equal(pending.length,1);
    assert.equal(pending[0].data.page,1);
    assert.equal(pending[0].data.table_number,undefined);
    assert.equal(JSON.parse(pending[0].data.filters).sales_id,'QA');
    reply();
    assert.equal($('#view_kothistory tbody tr').length,50);
    assert.equal($('.select2-selection').is(':focus'),true);
    assert.equal(clear.prop('hidden'),true);
    history.kothistoryTable();
    assert.equal(pending[0].data.table_number,undefined);
});

test('clearing while refresh is pending ignores the old result and never clears a different branch',t=>{
    const {$,pending,history,reply,local}=setup(t,'Patio 42');
    reply();reply();
    history.refreshVisible();
    const obsolete=pending.shift();
    $('[data-clear-table]').click();
    reply();reply(obsolete);
    assert.equal($('#view_kothistory tbody tr').length,50);
    $('#kot-history-table').val('Patio 42').trigger('change');
    reply();
    local.branch_id_set='b';
    $('[data-clear-table]').click();
    assert.equal(pending.length,0);
    local.branch_id_set='a';
    history.kothistoryTable();
    assert.equal(pending[0].data.table_number,'Patio 42');
});

test('history bill checks the reviewed sale and current branch through printer dispatch',async t=>{
    const {w,$,history,reply,records,local}=setup(t);
    const P=w.PosnicPro;
    const row=Object.assign(records[0],{sales_total:71,currencyCode:'INR',sale_process:'KOT'});
    reply();
    const origin=$('[data-ticket-tools] button')[0];
    const source=fs.readFileSync('frontend/static/script/js/modules/js/sales_view.js','utf8');
    const method=source.slice(source.indexOf('    printSale: function'),source.indexOf('    /* Shared by printing'));
    P.sales={view:w.eval('({'+method+'})')};
    const dispatched=[],errors=[];
    P.alert=(_,message)=>errors.push(message);
    let response,lookups=0,release;
    P.get=(url,done)=>{lookups++;response=data=>done({type:'success',data});};
    P.receiptDesigner={printSale:async(sale,layout,kitchen,options)=>{
        assert.equal(kitchen,true);
        assert.equal(options.preserveWorkspace,true);
        await new Promise(resolve=>release=resolve);
        options.beforeDispatch();
        dispatched.push(sale._id);
    }};
    const print=()=>history.print(row._id,{origin,row,valid:()=>local.branch_id_set==='a'});
    for (const change of [{_id:'other'},{table_number:'12'},{sale_process:'Add'},{sales_total:81},
        {order_state:'cancelled'},{floor_closed_at:'yesterday'},{currencyCode:'USD'}]) {
        const pending=print();
        response({...row,...change});
        await pending;
        assert.equal(release,undefined);
        assert.equal(history.viewLoading,false);
    }
    assert.equal(errors.length,7);
    const first=print();
    await print();
    assert.equal(lookups,8);
    response(row);
    local.branch_id_set='b';
    release();
    await first;
    assert.deepEqual(dispatched,[]);
    assert.equal(errors.length,7);
    assert.equal(origin.hasAttribute('aria-busy'),false);
    local.branch_id_set='a';
    const retry=print();
    response(row);
    release();
    await retry;
    assert.deepEqual(dispatched,[row._id]);
});

test('history actions keep one ticket, respect access changes and never act on dismissal',t=>{
    const {$,pending,history,reply}=setup(t);
    const win=$('#view_kothistory')[0].ownerDocument.defaultView;
    const proto=win.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;};
    proto.close=function(){this.open=false;};
    let write=false;
    win.PosnicPro.aclLoaded=()=>true;
    win.PosnicPro.checkAccess=(module,key)=>module==='sales' && (key==='read'||write);
    const calls=[];
    for(const action of ['view','edit','proceed','print','cancel']) history[action]=id=>calls.push([action,id]);
    reply();
    const button=$('[data-ticket-tools] button').eq(3);
    button.click();
    assert.equal($('[data-ticket-action]').length,2);
    assert.equal($('[data-ticket-action=lang_view]').is(':focus'),true);
    history.refreshVisible();
    assert.equal(pending.length,0);
    $('dialog').trigger('cancel');
    assert.equal(button.is(':focus'),true);
    assert.deepEqual(calls,[]);
    write=true;
    button.click();
    assert.equal($('[data-ticket-action]').length,5);
    write=false;
    $('[data-ticket-action=lang_settlement]').click();
    assert.deepEqual(calls,[]);
    write=true;
    for(const key of ['lang_view','lang_edit_kot','lang_settlement','lang_print_bill','lang_cancel_order']){
        button.click();
        $('[data-ticket-action='+key+']').click();
    }
    assert.deepEqual(calls,['view','edit','proceed','print','cancel'].map(name=>[name,'3']));
    $('[data-ticket-view]').first().click();
    assert.deepEqual(calls.at(-1),['view','0']);
});

test('a poll keeps the same ticket available until interaction ends and coalesces overlapping ticks',t=>{
    const {$,pending,history,reply}=setup(t);
    reply();
    const trigger=$('[data-ticket-tools] button').first()[0];
    history.refreshVisible();
    history.refreshVisible();
    assert.equal(pending.length,1);
    assert.equal(trigger.isConnected,true);
    trigger.focus();
    reply();
    assert.equal(trigger.isConnected,true);
    assert.equal($(trigger).is(':focus'),true);
    trigger.blur();
    history.refreshVisible();
    reply();
    assert.equal(trigger.isConnected,false);
    assert.equal($('#view_kothistory tbody tr').length,50);
});

test('ticket date respects the outlet midnight, operator language and configured date order',t=>{
    const {w,history}=setup(t);
    let pattern='dd/mm/yyyy',time='enable';
    const P=w.PosnicPro;
    P.timeZone=()=>'Asia/Tokyo';
    P.local={get:key=>key==='timeformat'?time:pattern};
    w.document.documentElement.lang='de-DE';
    const instant='2026-12-31T16:15:00Z';
    assert.equal(history.ticketDate(instant),'01/01/2027 01:15');
    pattern='d MM yy';
    time='disable';
    assert.equal(history.ticketDate(instant),'01 Januar 27');
    const clocks = new Map();
    const floor = date => history.ticketDate(date,clocks,{timeOnly:true});
    assert.equal(floor(instant),'01:15');
    assert.equal(history.ticketDate(instant,clocks,{timeOnly:true,timeZone:'UTC'}),'16:15');
    assert.equal(floor('12/31/2026 04:15 pm'),'16:15');
    assert.equal(floor('02/31/2026 04:15 pm'),'');
    assert.equal(floor('2026-12-31'),'');
    assert.equal(floor(null),'');
    pattern='yyyy/mm/dd';
    w.document.documentElement.lang='ar-EG';
    assert.equal(history.ticketDate(instant),'٢٠٢٧/٠١/٠١');
    assert.equal(history.ticketDate('2026-12-31'),'2026-12-31');
    time='enable';
    P.i18n.code=()=>'de-DE';
    assert.equal(history.ticketDate('12/31/2026 04:15 pm'),'2026/12/31 16:15');
    assert.equal(history.ticketDate('12/31/2026 12:15 am'),'2026/12/31 00:15');
    assert.equal(history.ticketDate('12/31/2026 12:15 pm'),'2026/12/31 12:15');
    assert.equal(history.ticketDate('02/31/2026 12:15 pm'),'02/31/2026 12:15 pm');
});

test('inspection labels removed dishes, isolates kitchen notes and does not open a live editor',t=>{
    const {$,history,reply}=setup(t);
    const win=$('#view_kothistory')[0].ownerDocument.defaultView;
    const proto=win.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;};
    proto.close=function(){this.open=false;};
    reply();
    const view=$('[data-ticket-view]').first()[0];
    const show=data=>history.showHistoryTicket(data,view,()=>true);
    win.eval(fs.readFileSync('frontend/static/script/js/modules/js/kot.js','utf8'));
    win.PosnicPro.kot={...win.PosnicPro.kot,tableFormat:ticket=>({
        money:amount=>ticket.currency_code+' '+Number(amount).toFixed(3),
        quantity:value=>String(value).replace('.',',')
    })};
    show({sales_id:'K-21',currency_code:'KWD',sales_total:10.025,items:[
        {item_name:'<em>Tea</em>',quantity:2,spice_level:1,item_note:'Light ice',item_description:'Unrelated',allergies:['<em>nuts</em>'],allergy_note:'No milk'},
        {item_name:'Extra',item_quantity:0,item_description:'Stock label',allergies:['milk']},
        {item_name:'Removed',status:'CANCELED'},
        {item_name:'Returned',return:true}
    ]});
    const ticket=$('#kot-history-detail');
    assert.equal(ticket.find('em,input').length,0);
    assert.equal(ticket.find('[data-ticket-total] bdi').text(),'KWD 10.025');
    assert.match(ticket.text(),/<em>Tea<\/em>/);
    assert.match(ticket.text(),/Light ice/);
    assert.equal(ticket.find('[data-spice]').text(),'Spice · Mild (1/3)');
    assert.deepEqual(Array.from(ticket.find('.kot-history-allergy bdi'),el=>el.textContent),['<em>nuts</em>','No milk','milk']);
    assert.equal(ticket.find('.kot-history-allergy').length,2);
    assert.doesNotMatch(ticket.text(),/Unrelated|Stock label/);
    assert.equal(ticket.find('[data-inactive]').length,2);
    assert.match(ticket.text(),/Already Returned/);
    assert.equal(ticket.find('button').length,2);
    ticket.trigger('cancel');
    assert.equal(view.ownerDocument.activeElement,view);
    show({sales_id:'K-22',order_state:'cancelled',items:[{item_name:'Tea'}]});
    assert.equal($('#kot-history-detail li[data-inactive]').length,1);
    $('#kot-history-detail').trigger('cancel');
    show({sales_id:'K-23',items:[]});
    assert.match($('#kot-history-detail').text(),/No items/);
    assert.equal($('#kot-history-detail [data-ticket-total]').length,0);
    assert.doesNotMatch($('#kot-history-detail').text(),/No milk/);
    $('#kot-history-detail').trigger('cancel');
});

test('table link cancellation stays with its original table, active branch and operator',t=>{
    const {$,local,history}=setup(t);
    const win=$('#view_kothistory')[0].ownerDocument.defaultView;
    win.eval(fs.readFileSync('frontend/static/script/js/modules/js/kot.js','utf8'));
    const P=win.PosnicPro;
    const trigger=$('<button data-cancel-ticket-id="a">').appendTo('body')[0];
    let permitted=false;
    P.aclLoaded=()=>true;
    P.checkAccess=(_,right)=>right==='read'||permitted;
    const calls=[];
    history.cancel=(...args)=>calls.push(args);
    P.kot.currentTableNumber='12';
    P.kot.cancelKOTFromList('a',trigger);
    assert.equal(calls.length,0);
    permitted=true;
    P.kot.cancelKOTFromList('a');
    assert.equal(calls.length,1);
    const [id,origin,valid,refresh]=calls[0];
    assert.equal(id,'a');assert.equal(origin,trigger);assert.equal(valid(),true);
    for(const [obj,key] of [[local,'branch_id_set'],[local,'userid'],[P.kot,'currentTableNumber']]){
        const old=obj[key];obj[key]='changed';assert.equal(valid(),false);obj[key]=old;
    }
    permitted=false;assert.equal(valid(),false);permitted=true;
    const loaded=[];
    P.kot.loadTables=()=>loaded.push('tables');
    P.kot.loadTableDetails=table=>loaded.push(table);
    refresh();
    assert.deepEqual(loaded,['tables','12']);
});

test('history cancellation uses the reviewed revision and a single order-specific approval',t=>{
    const {$,history,reply,pending}=setup(t);
    const win=$('#view_kothistory')[0].ownerDocument.defaultView;
    const proto=win.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;};
    proto.close=function(){this.open=false;};
    reply();
    const origin=$('[data-ticket-tools] button')[0];
    const P=win.PosnicPro;
    const sale={_id:'a',sales_id:'K-21',order_revision:'2026-12-27T10:20:01.123Z',
        sale_process:'KOT',payment_status:'Unpaid',items:[{item_name:'Tea'}]};
    let current=true,request,approvals=0,printed=0;
    const writes=[];
    P.kotWorkspace={editPayload:(s,items)=>({order_id:s._id,items,seen_at:s.order_revision})};
    P.kot={editLine:line=>line};P.kotPrint={afterSave:()=>printed++};
    P.alert=()=>{};P.posCan=()=>false;
    P.requireManagerApproval=(action,opts,yes,no)=>{approvals++;request={action,opts,yes,no};};
    P.put=(params,done,fail)=>writes.push({data:JSON.parse(params.data),done,fail});
    const open=(overrides={})=>history.showHistoryTicket({...sale,...overrides},origin,()=>current,true);
    for(const change of [{order_revision:null},{order_revision:'bad'},{payment_status:'Paid'},{order_state:'cancelled'}]){
        open(change);
        assert.equal($('[data-confirm-cancel]').length,0);
        $('#kot-history-detail header button').click();
    }
    open();$('#kot-history-detail header button').click();
    assert.equal(approvals,0);
    open();$('[data-confirm-cancel]').click();
    assert.equal(request.action,'void_sale');assert.equal(request.opts.saleId,'a');
    request.no();request.yes({});
    assert.equal(writes.length,0);
    open();$('[data-confirm-cancel]').click();
    current=false;request.yes({});current=true;
    assert.equal(writes.length,0);
    let clear=false;
    const guarded=()=>history.showHistoryTicket(sale,origin,()=>current,{options:{canCancel:()=>clear}});
    const previousApprovals=approvals;
    guarded();$('[data-confirm-cancel]').click();
    assert.equal(approvals,previousApprovals);
    assert.equal($('[data-cancel-ticket] [role=alert]').length,1);
    $('#kot-history-detail header button').click();
    clear=true;
    guarded();$('[data-confirm-cancel]').click();
    assert.equal(approvals,previousApprovals+1);
    clear=false;
    request.yes({approval_token:'expired'});
    clear=true;
    request.yes({approval_token:'expired'});
    assert.equal(writes.length,0);
    assert.equal(history.viewLoading,false);
    open();$('#kot-history-detail textarea').val('  Duplicate  ');$('[data-confirm-cancel]').click();
    request.yes({approval_token:'synthetic'});request.yes({});
    assert.equal(writes.length,1);
    assert.equal(writes[0].data.seen_at,sale.order_revision);
    assert.equal(writes[0].data.approval_token,'synthetic');
    assert.equal(writes[0].data.change_reason,'Duplicate');
    assert.equal(P._approvalToken,undefined);
    writes[0].fail({responseJSON:{message:'order_changed'}});
    writes[0].done({type:'success'});
    assert.equal(printed,0);
    assert.equal(pending.length,1);
    reply();
    assert.equal(writes.length,1);
});

test('history cards translate headings and order types while keeping custom text literal',t=>{
    const {w,$,records,reply}=setup(t);
    w.PosnicPro.i18n.t=(key,fallback)=>({lang_table:'الطاولة',lang_no_of_pax_2:'عدد الأشخاص',
        lang_dine_in:'داخل المطعم',lang_takeaway:'طلب خارجي'}[key] || fallback);
    records[0].person_count='<b>2</b>';
    records[1].dine_type='Take away';
    records[2].dine_type='<b>رئيسي</b>';
    const unrelated=$('<div class="table-number-hide" style="display:none">').appendTo('body');
    reply();
    assert.equal(unrelated.css('display'),'none');
    const rows=$('#view_kothistory tbody tr');
    assert.equal(rows.eq(0).find('[data-label="الطاولة"]').text(),'1');
    assert.equal(rows.eq(0).find('[data-label="عدد الأشخاص"]').text(),'<b>2</b>');
    assert.equal(rows.find('b').length,0);
    assert.deepEqual(Array.from(rows.slice(0,3).find('.order-type-column'),cell=>cell.textContent),
        ['داخل المطعم','طلب خارجي','<b>رئيسي</b>']);
});

test('standalone history keeps Classic edit while a blocked table edit offers round review',t=>{
    const {w,$,history}=setup(t);
    const id='b'.repeat(24);
    const routes=[];
    w.hasher={setHash:value=>routes.push(value)};
    const back=$('<button data-return-order>').appendTo('#kothistory');
    w.PosnicPro.kot_v2={canReturnToOrder:()=>true,openFromHistory:()=>false};
    history.edit(id);history.edit(id);
    assert.equal($('[data-round-review]').length,1);
    assert.equal(w.document.activeElement,back[0]);
    assert.equal(w.PosnicPro.kotorder,undefined);
    assert.deepEqual(routes,[]);
    back.remove();
    history.edit(id);
    assert.equal(w.PosnicPro.kotorder.editSaleId,id);
    assert.deepEqual(routes,['kotorder/'+id+'/edit']);
});

test('history routes item, discount and cancellation through the active workspace and preserves standalone actions',t=>{
    const {w,$,reply}=setup(t);
    const proto=w.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;};
    proto.close=function(){this.open=false;};
    const calls=[];
    w.PosnicPro.kot={showAddItemFromPanel:id=>calls.push(['classic add',id]),
        showDiscount:id=>calls.push(['classic discount',id])};
    reply();
    w.PosnicPro.kothistory.cancel=id=>calls.push(['classic cancel',id]);
    const back=$('<button data-return-order>').appendTo('#kothistory');
    w.PosnicPro.kot_v2={canReturnToOrder:()=>true,openFromHistory:(id,action)=>{
        calls.push([action,id]);return false;
    }};
    const choose=key=>{
        $('[data-ticket-tools] button').eq(3).click();
        $('[data-ticket-action='+key+']').click();
    };
    choose('lang_add_item');choose('lang_add_discount');choose('lang_cancel_order');
    assert.deepEqual(calls,[['add','3'],['discount','3'],['cancel','3']]);
    assert.equal(w.document.activeElement,back[0]);
    back.remove();
    choose('lang_add_item');choose('lang_add_discount');choose('lang_cancel_order');
    assert.deepEqual(calls.slice(3),[['classic add','3'],['classic discount','3'],['classic cancel','3']]);
});

test('an unsent round never falls through to Classic payment, standalone history still opens that ticket',t=>{
    const {w,$,history}=setup(t);
    const id='a'.repeat(24),calls=[];
    w.PosnicPro.sales={showPayment:value=>calls.push(value)};
    const back=$('<button data-return-order>').appendTo('#kothistory');
    w.PosnicPro.kot_v2={canReturnToOrder:()=>true,openFromHistory:(target,action)=>{
        assert.equal(target,id);
        assert.equal(action,'pay');
        return false;
    }};
    history.proceed(id);
    assert.deepEqual(calls,[]);
    assert.equal(w.document.activeElement,back[0]);
    assert.equal(w.PosnicPro.sales.kotPaymentMode,undefined);
    back.remove();
    history.proceed(id);
    assert.deepEqual(calls,[id]);
    assert.equal(w.PosnicPro.sales.kotPaymentMode,true);
});
