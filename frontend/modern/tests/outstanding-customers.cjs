'use strict';
const assert = require('node:assert/strict');
const { ObjectId } = require('mongodb');

// Run only in the disposable local shop. Exercise the existing popup explicitly:
// ordinary dashboard startup need not interrupt the operator with a dialog.
module.exports = async function outstandingCustomers(page, db) {
  assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
  const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
  assert.ok(branch?.license);
  const ledger=db.collection('transaction');
  assert.equal(await ledger.countDocuments(),0);
  const rows=Array.from({length:8},(_,index)=>({
   customer_id:new ObjectId(),customer_name:'Counter '+index,
   branch_id:branch._id,license:branch.license,type:'in',amount:10,pending:1+index,
   created_date:new Date(Date.now()-(9-index)*1000)
 }));
 rows[6].branch_id=new ObjectId();
 rows[7].license=new ObjectId();
 rows.push({...rows[5],customer_id:new ObjectId(),customer_name:"Paid",pending:0});
 rows.push({...rows[0],type:'out',pending:0,amount:2,updated_date:new Date()});
 const west=await db.collection('branches').findOne({branch_name:'West Market'});
 if(west)rows.push({...rows[0],branch_id:west._id,customer_id:new ObjectId(),customer_name:'West buyer',pending:9});
 await ledger.insertMany(rows);
 const snapshot=()=>ledger.find().sort({_id:1}).toArray();
 const before=await snapshot();
 const wait=s=>page.waitForSelector(s,{visible:true,timeout:9500});

  const trigger='#outstandingCustomersModal .modal-footer button';
  const tab='#customer-outstanding-tab-line';
  const requests=[];
  const record=req=>{
    const route=new URL(req.url()).pathname;
    if(route.endsWith('ReportTable')) requests.push(route);
  };
  const open=async(reopen=false)=>{
    await page.evaluate(()=>{
      window.reportShown=false;
      window.jQuery('#outstandingCustomersModal').one('shown.bs.modal',()=>{window.reportShown=true;});
    });
    if(reopen)await page.evaluate(()=>window.jQuery('#outstandingCustomersModal').modal('show'));
    else await page.evaluate(()=>{
      PosnicPro.local.remove('outstandingModalShown');
      PosnicPro.dashboard.getDashboardPendingActivities('today');
    });
    await wait(trigger);
    await page.waitForFunction(()=>window.reportShown,{timeout:5000});
    await page.focus(trigger);
    await page.keyboard.press('Enter');
  };
  const read=()=>page.evaluate(()=>({
    due:$('.customer_outstanding_overalldue').first().text(),
    pending:$('.customer_outstanding_salepending').first().text(),
    rows:Array.from(document.querySelectorAll('#view_customeroutstandingreport tbody tr'),tr=>
      Array.from(tr.cells,cell=>cell.textContent.trim()))
  }));
  page.on('request',record);
  try {
    await page.waitForFunction(()=>window.PosnicPro?.dashboard?.outstandingCustomerViewAllClick && location.hash==='#/dashboard');
    const restricted=process.argv.includes('--restricted');
    if(restricted || process.argv.includes('--summary-only')){
      const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/dashboard/getPendingActivities');
      await page.evaluate(()=>{
        PosnicPro.local.remove('outstandingModalShown');
        document.querySelector('#OutstandingCustomersView').textContent='Previous result';
        PosnicPro.dashboard.getDashboardPendingActivities('today');
      });
      const result=await (await reply).json();
      assert.equal(result.canViewReport,false);
      await page.waitForFunction(()=>!document.querySelector('#OutstandingCustomersView').textContent.includes('Previous result'),{timeout:5000});
      if(restricted){
        assert.equal(result.financials,false);
        assert.deepEqual(result.data,[]);
        assert.equal(await page.$('#outstandingCustomersModal.show'),null);
        assert.equal(await page.$eval('#OutstandingCustomersView',el=>el.textContent),'');
      }else{
        assert.equal(result.data.length,4);
        await wait('#outstandingCustomersModal.show .customer-card');
        assert.equal(await page.$eval(trigger,el=>el.getClientRects().length),0);
        assert.equal(await page.$eval('#OutstandingCustomersView',el=>el.children.length),4);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/summary.png'});
      }
      assert.deepEqual(requests,[]);
      assert.deepEqual(await snapshot(),before);
      console.log('PASS outstanding visibility',restricted?'restricted cashier':'summary only');
      return;
    }
    // Keep the first open unresolved until after the cashier dismisses the dialog.
    await page.evaluate(()=>{
      const lazy=PosnicPro.lazy, original=lazy.load;
      lazy.load=function(name){
        if(name!=='reports')return original.call(this,name);
        lazy.load=original;
        return new Promise(resolve=>{ window.releaseReport=resolve; });
      };
    });
    await open();
    await page.waitForFunction(()=>!!window.releaseReport);
    await page.evaluate(()=>window.jQuery('#outstandingCustomersModal').one('hidden.bs.modal',()=>{window.closedReport=true;}));
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.closedReport===true,{timeout:4000});
    await page.waitForSelector('#outstandingCustomersModal',{hidden:true,timeout:4000});
    await page.evaluate(()=>{window.releaseReport();delete window.releaseReport;});
    await page.waitForFunction(()=>!document.querySelector('#outstandingCustomersModal .modal-footer button').hasAttribute('aria-busy'));
    assert.equal(new URL(page.url()).hash,'#/dashboard');
    assert.deepEqual(requests,[]);
    console.log('STATE closing the pending popup cancelled navigation');
    await open(true);
    await wait(tab+'.active:focus');
    await page.waitForFunction(()=>document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===5,{timeout:9000});
    const first=await read();
    assert.deepEqual(requests,['/customers/customerOutstandingReportTable']);
    assert.equal(first.due,'-21.00');
    assert.equal(first.pending,'-21.00');
    assert.deepEqual(first.rows.map(row=>row[1]),['Counter 0','Counter 5','Counter 4','Counter 3','Counter 2']);
    assert.match(first.rows[0][4],/8\.00$/);
    assert.doesNotMatch(first.rows[1][3],/-0\.00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/first.png'});
    await page.focus('button.next[data-id="customeroutstandingreport"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===1,{timeout:7000});
    const second=await read();
    assert.deepEqual(second.rows.map(row=>row[1]),['Counter 1']);
    assert.equal(second.due,first.due);
    assert.equal(second.pending,first.pending);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/second.png'});
    if(west){
      const pick=async name=>{
        if(!await page.$('#customer-report-filters[open]'))await page.click('.customer-report-toggle');
        await wait('#customer-report-filters[open] .select2-selection');
        if(!await page.$('#customer-report-filters .select2-results__option'))await page.click('#customer-report-filters .select2-selection');
        await wait('#customer-report-filters .select2-results__option');
        const input='#customer-report-filters .select2-search__field';
        const visible=await page.evaluate(()=>{
          const panel=document.querySelector('#customer-report-filters').getBoundingClientRect();
          const list=document.querySelector('#customer-report-filters .select2-results').getBoundingClientRect();
          return list.bottom<=panel.bottom+1;
        });
        assert.ok(visible,'Branch menu fits inside the dialog');
        await page.focus(input);
        await page.keyboard.type(name);
        await page.waitForFunction(label=>document.querySelector('#customer-report-filters .select2-results__option--highlighted')?.textContent.trim()===label,{timeout:4000},name);
        await page.keyboard.press('Enter');
      };
      if(process.argv.includes('--outstanding-export')){
        const fs=require('node:fs'),path=require('node:path');
        const target=process.env.BOARD;
        assert.ok(target);
        const client=await page.createCDPSession();
        const downloads=[];
        client.on('Browser.downloadWillBegin',e=>downloads.push(e.suggestedFilename));
        await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.resolve(target),eventsEnabled:true});
        const clickExport=kind=>page.click('#customerreport_new .report-export-options button:nth-child('+({pdf:1,csv:2,xls:3,email:4}[kind])+')');
        for(const kind of ['csv','xls','pdf']){
          const file=path.join(target,'customer-report.'+kind);
          assert.ok(!fs.existsSync(file));
          await clickExport(kind);
          for(let i=0;i<100&&!fs.existsSync(file);i++)await new Promise(resolve=>setTimeout(resolve,100));
          const data=fs.readFileSync(file,'utf8');
          if(kind==='pdf')assert.ok(data.startsWith('%PDF'));
          else {
            for(let i=0;i<6;i++)assert.equal(data.split('Counter '+i).length,2);
            assert.doesNotMatch(data,/West buyer|Paid|Counter [67]|12:00 AM/);
            assert.match(data,/Outstanding Customers/);
            assert.match(data,/Test Bakery/);
            assert.equal(data.split('INR -21.00').length,3);
          }
          console.log('STATE downloaded',kind,fs.statSync(file).size);
          await page.waitForFunction(()=>$('#view_customeroutstandingreport').data('current_page')===2 &&
            $('#view_customeroutstandingreport tbody tr').length===1 && !$('.outstanding-spinner').length,{timeout:6000});
          assert.deepEqual(await read(),second);
        }
        await page.evaluate(()=>{ $(document).one('shown.bs.modal','#report_email_modal',()=>{window.emailOpened=true;}); });
        await clickExport('email');
        await page.waitForFunction(()=>window.emailOpened,{timeout:10000});
        const preview=await page.evaluate(()=>new Promise(resolve=>{
          PosnicPro.reportExport._emailJob.builder(doc=>resolve(doc.output('arraybuffer').byteLength));
        }));
        assert.ok(preview>1000);
        await page.keyboard.press('Escape');
        await page.waitForFunction(()=>!document.querySelector('.modal-backdrop,#report_email_modal.show') && !document.body.classList.contains('modal-open'),{timeout:7000});
        console.log('STATE email attachment built without sending',preview);
        await page.evaluate(()=>{
          const get=PosnicPro.get;
          PosnicPro.get=function(params,ok,fail){
            if(params.url!=='customers/customerOutstandingReportTable')return get.apply(this,arguments);
            PosnicPro.get=get;
            return get.call(this,params,result=>{window.releaseExport=()=>ok(result);},fail);
          };
        });
        await clickExport('csv');
        await page.waitForFunction(()=>!!window.releaseExport,{timeout:5000});
        await pick('West Market');
        await page.waitForFunction(()=>$('.customer_outstanding_overalldue').first().text()==='-30.00',{timeout:6000});
        await page.evaluate(()=>window.releaseExport());
        await new Promise(resolve=>setTimeout(resolve,1200));
        const files=downloads.filter(name=>name.endsWith('.csv'));
        const state=await page.evaluate(()=>[$('#view_customeroutstandingreport').data('current_page'),$('#view_customeroutstandingreport tbody tr').length]);
        console.log('STATE interrupted',files.length,state);
        assert.equal(files.length,1);
        assert.deepEqual(state,[1,5]);
        assert.deepEqual(await snapshot(),before);
        console.log('PASS interrupted export and original page restoration');
        return;
      }
      await page.evaluate(()=>{
        const get=PosnicPro.get;
        PosnicPro.get=function(params,ok,fail){
          if(params.url!=='customers/customerOutstandingReportTable')return get.apply(this,arguments);
          PosnicPro.get=get;
          return get.call(this,params,result=>{window.bothDue=result.data.totals.due; window.releaseBoth=()=>ok(result);},fail);
        };
      });
      await pick('West Market');
      await page.waitForFunction(()=>!!window.releaseBoth,{timeout:9000});
      console.log('STATE first',await page.evaluate(()=>[$('#customer_branch_value').val().length,window.bothDue]));
      assert.equal(await page.evaluate(()=>window.bothDue),30);
      await page.click('#customer-report-filters .select2-selection__choice[title="Test Bakery"] .select2-selection__choice__remove');
      await page.waitForFunction(()=>$('.customer_outstanding_overalldue').first().text()==='-9.00',{timeout:9000});
      const latest=await read();
      assert.deepEqual(latest.rows.map(row=>row[1]),['West buyer']);
      await page.evaluate(()=>window.releaseBoth());
      console.log('STATE latest and after late reply',latest.due,(await read()).due);
      assert.deepEqual(await read(),latest);
      assert.equal(await page.evaluate(()=>PosnicPro.local.get('branch_id_set')),String(branch._id));
      assert.equal(await page.evaluate(()=>$('#customerreport_new .report-export-options button:enabled').length),4);
      if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/west.png'});

      // A subsequent outlet configuration change must never combine EUR with INR.
      await db.collection('branches').updateOne({_id:west._id},{$set:{currency:'€',currency_code:'EUR'}});
      const [rejected]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname==='/customers/customerOutstandingReportTable',{timeout:16000}),
        pick('Test Bakery')
      ]);
      assert.equal(rejected.status(),409);
      assert.equal((await rejected.json()).code,'outlet_currency');
      await page.waitForFunction(()=>!document.querySelector('.outstanding-spinner'),{timeout:5000});
      assert.deepEqual(await read(),{due:'—',pending:'—',rows:[]});
      assert.equal(await page.evaluate(()=>$('#customerreport_new .report-export-options button:disabled').length),4);
      console.log('PASS mixed currency refused, no stale rows, balance or export');
    }
    assert.deepEqual(await snapshot(),before);
    console.log('PASS outstanding tab focus, one read, six customers, both totals 21 on both pages, unchanged ledger');
  } finally {
    page.off('request',record);
  }
};
