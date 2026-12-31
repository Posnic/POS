import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountDocumentBrowser } from "../quote-browser.mjs";

for (const [scenario, check, message] of [
  ["original till", {request_id:"payment-a", amount:10,method:"Cash"}, "Do not collect again"],
  ["different register", {blocked:true}, "Check on the original till"],
  ["unreadable local state", {unreadable:true}, "The saved order could not be read"],
  ["confirmed invoice", undefined, "Balance due"],
]) {
  test("Invoice detail on " + scenario, async t => {
    const dom = new JSDOM("<main></main>");
    const {window} = dom;
    t.after(()=>window.close());
    const {document} = window;
    for(const [key,value] of Object.entries({document,window,Option:window.Option})){
        const previous=Object.getOwnPropertyDescriptor(globalThis,key);
        Object.defineProperty(globalThis,key,{value,configurable:true});
        t.after(()=>{if(previous) Object.defineProperty(globalThis,key,previous); else delete globalThis[key];});
    }
    const root=document.querySelector("main");
    const browser=mountDocumentBrowser(root,{
      actions:{register(button){root.append(button);}},
      invoices:true,
      branchCountry:"IN",
      client:{localOnly:true,zone:"UTC",hasPendingPayment:id=>id==="local",async read({id}){
        if(!id) return {meta:{page:1},rows:["local","server","ordinary"].map(key=>({
          id:key,number:key,status:key==="server"?"collecting":"partial",
          created:"2026-12-01",due:"2026-12-10",total:34,balance:24,overdue:true,
          currencyCode:"INR",currencyDigits:2
        }))};
        return {id,number:"INV-1",status:"partial",created:"2026-12-01",due:"2026-12-10",
          items:[{name:"Coffee",qty:1,price:34,total:34}],currency:"INR",currencyDigits:2,
          total:34,paid:10,balance:24,overdue:true,check,paperRevision:"synthetic"};
      }},
      on:(target,event,fn)=>target.addEventListener(event,fn),
      t:(_,fallback)=>fallback,locale:"en-IN",signal:new window.AbortController().signal,
    });
    // jsdom omits native modal display. Real focus and activation run in the Chrome sandbox.
    root.querySelector("dialog").showModal ??= function(){this.open=true;};
    if (!check) {
      browser.button.click();
      await new Promise(resolve=>setImmediate(resolve));
      for(const key of ["server","local","ordinary"]){
        const button=root.querySelector('.qb-rows button[data-id="'+key+'"]');
        assert.ok(button,key);
        if(key==="ordinary"){
          assert.match(button.textContent,/Balance due/);
          assert.match(button.textContent,/Overdue/);
        }else{
          assert.match(button.textContent,/Check payment status/);
          assert.doesNotMatch(button.textContent,/Balance due|Overdue|Partially paid|Due date/);
        }
      }
      root.querySelector('[data-id="ordinary"]').click();
    } else browser.show("invoice-a",()=>{});
    await new Promise(resolve=>setImmediate(resolve));
    const detail=root.querySelector(".qb-detail");
    assert.equal(detail.hidden,false);
    assert.ok(detail.textContent.includes(message),detail.textContent);
    assert.ok(detail.textContent.includes("Total"));
    assert.equal(!!detail.querySelector("#invoice-preview-pdf"),!check);
    assert.equal(!!detail.querySelector("#invoice-preview-message"),!check);
    assert.equal(!!detail.querySelector("#invoice-resume"),!!check?.request_id);
    if(check){
      assert.doesNotMatch(detail.textContent,/Partially paid|Balance due|Overdue|Due date/);
      assert.equal(detail.querySelector("#invoice-receive"),null);
    }else assert.match(detail.textContent,/Partially paid/);
  });
}
