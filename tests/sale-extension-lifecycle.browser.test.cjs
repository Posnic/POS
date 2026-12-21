'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('sale extensions follow the authorised workspace across refresh and recovery',async t=>{
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const fixture=async t=>{
    const page=await browser.newPage();
    t.after(()=>page.close());
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    t.after(()=>assert.deepEqual(errors,[]));
    await page.goto('about:blank#/sales/new');
    await page.setContent(`<main id="sales_new"><input id="sales_new_item_name">
      <div id="sale-header-actions"></div><table id="sales_new_items_table"><tbody></tbody></table>
      <button id="sales_save_button">Pay</button></main>
      <span id="extensions_title"></span><span id="extensions_status"></span>`);
    await page.evaluate(()=>{
      window.actor='owner';
      window.branch='north';
      window.pending=[];
      window.printIds=[];
      window.alerts=[];
      window.added=[];
      window.cleared=0;
      window.product='123456789012345678901234';
      window.provider=(id='practice.tools',version='1')=>({
        id,version,enabled:true,installed:true,salesWorkspace:{version:1,
          controls:[{id:'review',action:'review',label:id,placements:['sale'],tone:'secondary'}],
          events:{checkout:'review'},policies:{useDefaultOpenPrice:true},clearCartOn:['draft.create']}
      });
      window.$=()=>({attr:()=>'',val:()=>''});
      window.PosnicPro={
        local:{get:key=>key==='userid'?window.actor:branch},HideSideBarModal(){},alert:(_,message)=>alerts.push(message),
        i18n:{t:(_,fallback)=>fallback},
        request:(params,ok,fail)=>pending.push({url:params.url,ok,fail}),
        get:(url,ok,fail)=>pending.push({url,ok,fail}),
        printSettings:{configureExtensions:items=>{window.printIds=items.map(x=>x.id)}},
        sales:{SaleAction:'add',addSalesLineItems:item=>added.push(item.id),clear:{cartItems:()=>window.cleared++}}
      };
      window.PosnicExtensionFrame={mount:opts=>{
        window.frameRequest=opts.request;
        opts.container.textContent='Ready';
        return {destroy(){window.frameRequest=null}};
      }};
      window.refresh=()=>PosnicPro.extensions.refreshMenu();
      window.load=async(...items)=>{
        const result=refresh();pending.pop().ok({extensions:items});await result;
      };
      window.tools=()=>Array.from(document.querySelectorAll('[data-extension-control]'),x=>x.innerText);
      window.line=()=>{document.querySelector('tbody').innerHTML='<tr><td id="addSalesLineItemId_'+product+'">'+product+'</td>'+
        '<td id="touchsale_item_qty'+product+'">1</td><td id="addSalesLineTotal_'+product+'">50</td>'+
        '<td id="saleInlineItemPrice_'+product+'">50</td></tr>'};
    });
    for(const file of ['extensions.js','sale-extensions.js']){
      await page.addScriptTag({path:path.join(__dirname,'../frontend/static/script/js/modules/js',file)});
    }
    await page.evaluate(()=>load(provider()));
    return page;
  };
  await t.test('a shop change clears policies and controls before the next list resolves',async t=>{
    const page=await fixture(t);
    const result=await page.evaluate(async()=>{
      branch='south';
      const loading=refresh();
      const before=[tools(),printIds,PosnicPro.saleExtensions.policy('useDefaultOpenPrice')];
      pending.pop().ok({extensions:[provider('south.tools')]});await loading;
      const after=tools();
      branch='';await refresh();
      return {before,after,empty:tools()};
    });
    assert.deepEqual(result,{before:[[],[],false],after:['south.tools'],empty:[]});
  });
  await t.test('an older menu failure cannot erase newer printer or sale choices',async t=>{
    const page=await fixture(t);
    assert.deepEqual(await page.evaluate(async()=>{
      const old=refresh();const late=pending.pop();
      await load(provider('new.tools'));late.fail({status:503});await old;
      return [printIds,tools()];
    }),[['new.tools'],['new.tools']]);
  });
  await t.test('incompatible, removed, disabled and conflicting owners never intercept Pay',async t=>{
    const page=await fixture(t);
    assert.deepEqual(await page.evaluate(async()=>{
      const a=provider(),b=provider('other.tools');
      const result=[];
      for(const items of [[{...a,installed:false}],[{...a,enabled:false}],
        [{...a,salesWorkspace:{...a.salesWorkspace,version:9}}],[a,b]]){
        await load(...items);
        result.push([tools().length,PosnicPro.saleExtensions.dispatch('checkout')]);
      }
      return result;
    }),Array.from({length:4},()=>[0,false]));
  });
  await t.test('a delayed restore cannot append lines after disable and reactivation',async t=>{
    const page=await fixture(t);
    assert.deepEqual(await page.evaluate(async()=>{
      const outcome=PosnicPro.saleExtensions.restore(provider().id,{
        lines:[{productId:product,quantityMilli:1000,sellingPrice:50}]
      },branch).then(()=>true,()=>false);
      const read=pending.shift();
      await load();await load(provider());
      read.ok({type:'success',data:{available_quantity:4}});
      return [await outcome,added,tools()];
    }),[false,[],['practice.tools']]);
  });
  await t.test('a missing permission removes sale controls and retires an old view',async t=>{
    const page=await fixture(t);
    assert.deepEqual(await page.evaluate(async()=>{
      line();PosnicPro.saleExtensions.dispatch('checkout');
      const [menu,view]=pending.splice(0);
      menu.fail({status:403});
      await new Promise(r=>setTimeout(r,0));
      view.ok({displayName:'Retired',view:{}});
      await new Promise(r=>setTimeout(r,0));
      return [tools(),!!window.frameRequest,!!document.querySelector('[role=dialog]'),cleared];
    }),[[],false,false,0]);
  });
  await t.test('changing cashier in the same branch retires the previous frame and policy',async t=>{
    const page=await fixture(t);
    assert.deepEqual(await page.evaluate(async()=>{
      line();PosnicPro.saleExtensions.dispatch('checkout');
      const [menu,view]=pending.splice(0);
      view.ok({displayName:'Review',view:{}});
      await new Promise(r=>setTimeout(r,0));
      const mounted=!!window.frameRequest;
      window.actor='cashier';
      const loading=refresh();
      menu.ok({extensions:[provider()]});
      pending.pop().fail({status:503});await loading;
      return [mounted,!!window.frameRequest,tools(),printIds,cleared];
    }),[true,false,[],[],0]);
  });
  await t.test('retirement targets only the affected extension and survives a failed refresh',async t=>{
    const page=await fixture(t);
    assert.deepEqual(await page.evaluate(async()=>{
      PosnicPro.saleExtensions.retire('unrelated.tools');
      const unchanged=tools();
      PosnicPro.saleExtensions.retire(provider().id);
      const loading=refresh();pending.pop().fail({status:503});await loading;
      return [unchanged,tools(),cleared];
    }),[['practice.tools'],[],0]);
  });
  await t.test('a cashier change during the read prevents printing and restoring before menu refresh',async t=>{
    const page=await fixture(t);
    const result=await page.evaluate(async()=>{
      let prints=0;
      PosnicPro.receiptDesigner={printSale:()=>{prints++;}};
      line();PosnicPro.saleExtensions.dispatch('checkout');
      const [menu,view]=pending.splice(0);
      menu.ok({extensions:[provider()]});
      view.ok({displayName:'Review',view:{}});
      await new Promise(r=>setTimeout(r,0));
      const receipt=frameRequest('receipt',{id:'draft'}).then(()=>true,()=>false);
      const read=pending.shift();
      window.actor='cashier';
      read.ok({kind:'pending',document:{items_total:50}});
      const printed=await receipt;
      document.querySelector('.sale-extension-back').click();
      document.querySelector('tbody').replaceChildren();
      await load(provider());
      const restore=PosnicPro.saleExtensions.restore(provider().id,{
        lines:[{productId:product,quantityMilli:1000,sellingPrice:50}]
      },branch).then(()=>true,()=>false);
      window.actor='owner';
      pending.shift().ok({type:'success',data:{available_quantity:4}});
      return [printed,prints,await restore,added];
    });
    assert.deepEqual(result,[false,0,false,[]]);
  });
  await t.test('a transient same-shop list failure keeps the pending command and cart',async t=>{
    const page=await fixture(t);
    const result=await page.evaluate(async()=>{
      line();PosnicPro.saleExtensions.dispatch('checkout');
      const [menu,view]=pending.splice(0);
      view.ok({displayName:'Review',view:{}});
      await new Promise(r=>setTimeout(r,0));
      const command=frameRequest('command',{command:{type:'draft.create'},requestKey:'sample'}).catch(()=>{});
      menu.fail({status:503});
      pending.shift().fail({status:0});await command;
      const back=document.querySelector('.sale-extension-back');
      return [back?.disabled,tools(),cleared,pending.length,document.querySelectorAll('tbody tr').length];
    });
    assert.deepEqual(result,[true,['practice.tools'],0,0,1]);
  });
});