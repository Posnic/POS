"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");
const source = fs.readFileSync(require.resolve("../frontend/static/script/js/modules/js/sales-team.js"), "utf8");

function setup(managedInCloud) {
  const dom = new JSDOM('<nav id="team-nav"></nav><main id="team-panel"></main>', {runScripts:"outside-only"});
  const {window} = dom;
  const data = {
    managedInCloud, mode:"required", month:"2026-12", accounts:[],
    people:[{id:"a", name:"Anu",code:"S01",active:true},{id:"b",name:"Lee",code:"S02",active:false}],
    plans:[{id:"p", name:"Winter", month:"2026-12",method:"bill",ids:["a"]}],
  };
  window.PosnicPro = {
    local:{get:()=>""},
    get:({url},ok,fail)=>url==="sales-team/manage"?ok({data}):fail({message:"Report unavailable"}),
  };
  window.eval(source);
  return {window, data, panel:window.document.querySelector("main"),load:window.PosnicPro.salesTeam.load};
}

test("paired till shows synced people, badges, plans and rules without editing", async t=>{
 const {window,data,panel,load}=setup(true);
 t.after(()=>window.close());
 await load("people");
 assert.match(panel.textContent,/Manage → Sales Team/);
 assert.deepEqual([...panel.querySelectorAll("[data-do]")].map(b=>b.dataset.do),["download","print"]);
 assert.equal(panel.querySelector("form"),null);
 const filter=panel.querySelector("#team-filter");
 filter.value="S01";filter.dispatchEvent(new window.Event("input",{bubbles:true}));
 assert.deepEqual([...panel.querySelectorAll("[data-person]")].map(r=>r.hidden),[false,true]);
 await load("plans");
 assert.match(panel.textContent,/Winter/);
 assert.equal(panel.querySelector("form,button"),null);
 await load("rules");
 assert.match(panel.textContent,/Always ask/);
 assert.equal(panel.querySelector("form,button"),null);
 await load("report");
 assert.ok(panel.querySelector("[data-save=report]"));
 data.people=[];
 await load("people");
 assert.doesNotMatch(panel.textContent,/Add a salesperson|Add salesperson/);
 assert.match(panel.textContent,/No salespeople synced/);
});

test("standalone, cloud and older servers keep editors",async t=>{
 for(const flag of [false,undefined]){
 const {window,panel,load}=setup(flag);
 t.after(()=>window.close());
 for(const [tab,form] of [["people","person"],["plans","plan"],["rules","rules"]]){
 await load(tab);
 assert.ok(panel.querySelector('[data-save="'+form+'"]'),panel.textContent);
 assert.equal(panel.querySelector("[role=note]"),null);
 }
 }
});

test("manage response matches the paired desktop write guard",async t=>{
 const Base=require("../api/src/models/base.model");
 const Controller=require("../api/src/controllers/base.controller");
 const router=require("../api/src/routes/sales-team.routes");
 t.mock.method(Controller.prototype,"checkPermission",()=>true);
 t.mock.method(Base,"getDb",async()=>({collection:name=>({
 findOne:async()=>name==="branches"?{sales_team_enable:true,time_zone:"UTC"}:null,
 find:()=>({toArray:async()=>[]})
 })}));
 const req={user:{},tenantContext:{licenseId:"a".repeat(24),branchId:"b".repeat(24)}};
 async function call(method){
 const route=router.stack.find(l=>l.route?.path==="/manage" && l.route.methods[method]).route;
 const res={set(){}, status(code){this.code=code;return this},json(body){this.body=body}};
 await route.stack[0].handle(req,res);
 return res;
 }
 const env={...process.env};
 t.after(()=>{for(const k of ["POSNIC_DESKTOP","POSNIC_SYNC_PAIRED"])if(env[k]===undefined) delete process.env[k];else process.env[k]=env[k]});
 for(const [desktop,paired,expected] of [["0","1",false],["1","0",false],["1","1",true]]){
 process.env.POSNIC_DESKTOP=desktop;process.env.POSNIC_SYNC_PAIRED=paired;
 assert.equal((await call("get")).body.data.managedInCloud,expected);
 }
 assert.equal((await call("post")).code,409);
});
