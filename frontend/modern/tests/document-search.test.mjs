import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountDocumentBrowser } from "../quote-browser.mjs";

for (const kind of ["invoice", "quote"]) {
  test(kind + " search reuses one read and never queues an open", async t => {
    const {window} = new JSDOM("<main></main>");
    t.after(() => window.close());
    const {document} = window;
    for (const [name,value] of Object.entries({window,document,Option:window.Option})) {
      const previous = Object.getOwnPropertyDescriptor(globalThis,name);
      Object.defineProperty(globalThis,name,{value,configurable:true});
      t.after(() => {
        if (previous) Object.defineProperty(globalThis,name,previous);
        else delete globalThis[name];
      });
    }
    const root = document.querySelector("main");
    const reads = [];
    const client = {
      localOnly:true, zone:"UTC",
      read(query) { return new Promise(resolve => reads.push({query,resolve})); }
    };
    const view = mountDocumentBrowser(root, {
      invoices:kind==="invoice",client,branchCountry:"IN",locale:"en-IN",
      actions:{register(button){root.append(button);}},
      signal:new window.AbortController().signal,t:(_,fallback)=>fallback,
      on:(target,name,listener)=>target.addEventListener(name,listener)
    });
    root.querySelector("dialog").showModal ??= function(){this.open=true;};
    const field = root.querySelector("input[type=search]");
    const list = root.querySelector(".qb-rows");
    const type = value => {
      field.focus();
      field.value=value;
      field.dispatchEvent(new window.Event("input",{bubbles:true}));
    };
    const key = (target,name,extra={}) => target.dispatchEvent(new window.KeyboardEvent(
      "keydown",{key:name,bubbles:true,cancelable:true,...extra}
    ));
    const enter = () => {
      if(key(field,"Enter")) field.form.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
    };
    const respond = async (index,number) => {
      reads[index].resolve({meta:{page:1},rows:[
        {id:number,number,status:"draft",created:"2026-12-01",currencyCode:"INR",currencyDigits:2,total:34}
      ]});
      await new Promise(resolve=>setImmediate(resolve));
    };
    view.button.click();
    await respond(0,"123");
    type("456");
    enter();
    enter();
    assert.equal(reads.length,2,"repeated Enter during a read");
    assert.equal(reads[1].query.search,"456");
    await respond(1,"456");
    assert.equal(document.activeElement,list.firstElementChild);
    assert.equal(key(list.firstElementChild,"Enter",{repeat:true}),false);
    assert.equal(reads.length,2);
    key(document.activeElement,"ArrowUp");
    assert.equal(document.activeElement,field);
    enter();
    assert.equal(reads.length,2,"same visible matching results");
    assert.equal(document.activeElement,list.firstElementChild);
    type("789");
    enter();
    const filters = root.querySelector("summary");
    filters.focus();
    await respond(2,"789");
    assert.equal(document.activeElement,filters,"a slow response must not steal focus");
    type("old");
    enter();
    type("new");
    enter();
    await respond(4,"new");
    await respond(3,"old");
    assert.equal(document.activeElement.dataset.id,"new");
    assert.equal(reads.length,5);
    field.focus();
    assert.ok(key(field,"Enter",{isComposing:true}));
    assert.ok(key(field,"Enter",{altKey:true}));
    assert.equal(document.activeElement,field);
    assert.equal(key(field,"ArrowDown"),false);
    list.firstElementChild.click();
    assert.equal(reads[5].query.id,"new");
  });
}
